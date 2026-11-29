/**
 * Export credit training dataset from tbl_bre_credit_runs.features_snapshot
 * joined with tbl_credit_ml_labels.
 *
 * Usage:
 *   node scripts/export-credit-training-data.js [--out=./exports/credit_training.csv]
 *
 * Applies training-only preprocess (median impute, p99 cap, log1p on money cols).
 * Does NOT change live decisioning.
 */

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const db = require('../config/database');
const TABLES = require('../config/tables');
const {
  ALL_FEATURE_NAMES,
  FEATURE_SCHEMA_VERSION,
  FEATURE_BY_NAME,
} = require('../modules/credit-decision/features/featureSchema');
const { applyTrainingPreprocess } = require('../modules/credit-decision/features/featureTransforms');

function parseArgs() {
  const outArg = process.argv.find((a) => a.startsWith('--out='));
  const out = outArg
    ? outArg.slice('--out='.length)
    : path.join(__dirname, '../exports', `credit_training_${FEATURE_SCHEMA_VERSION}_${Date.now()}.csv`);
  return { out };
}

function csvEscape(v) {
  if (v == null) return '';
  const s = String(v);
  if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

async function main() {
  const { out } = parseArgs();
  fs.mkdirSync(path.dirname(out), { recursive: true });

  const rows = await db.queryAll(
    `SELECT r.id AS run_id, r.loan_application_id, r.final_verdict, r.feature_schema_version,
            r.features_snapshot, r.override_action, l.label, l.max_dpd, l.label_window_months
     FROM ${TABLES.BRE_CREDIT_RUNS} r
     LEFT JOIN ${TABLES.CREDIT_ML_LABELS} l ON l.loan_application_id = r.loan_application_id
     WHERE r.features_snapshot IS NOT NULL
     ORDER BY r.id ASC`
  );

  if (!rows.length) {
    console.log('No feature snapshots found. Run credit decisions after migration 087.');
    process.exit(0);
  }

  const moneyColumns = ALL_FEATURE_NAMES.filter((n) => {
    const meta = FEATURE_BY_NAME[n];
    return (
      meta &&
      (/_amount$|_total$|_balance$|income|salary_total|loan_repayment_total|sanctioned|outstanding/.test(n) ||
        /Currency|Float/i.test(String(meta.dtype)))
    );
  });
  const binaryColumns = ALL_FEATURE_NAMES.filter((n) => FEATURE_BY_NAME[n]?.dtype === 'binary');

  const featureRows = [];
  for (const row of rows) {
    let snap = row.features_snapshot;
    if (typeof snap === 'string') {
      try {
        snap = JSON.parse(snap);
      } catch {
        continue;
      }
    }
    const feat = {};
    for (const name of ALL_FEATURE_NAMES) {
      feat[name] = snap[name] == null ? null : snap[name];
    }
    featureRows.push({
      run_id: row.run_id,
      loan_application_id: row.loan_application_id,
      final_verdict: row.final_verdict,
      override_action: row.override_action,
      label: row.label == null ? '' : row.label,
      max_dpd: row.max_dpd == null ? '' : row.max_dpd,
      label_window_months: row.label_window_months == null ? '' : row.label_window_months,
      ...feat,
    });
  }

  const processed = applyTrainingPreprocess(
    featureRows.map((r) => {
      const onlyFeats = {};
      for (const n of ALL_FEATURE_NAMES) onlyFeats[n] = r[n];
      return onlyFeats;
    }),
    { moneyColumns, binaryColumns }
  );

  const metaCols = [
    'run_id',
    'loan_application_id',
    'final_verdict',
    'override_action',
    'label',
    'max_dpd',
    'label_window_months',
  ];
  const header = [...metaCols, ...ALL_FEATURE_NAMES];
  const lines = [header.map(csvEscape).join(',')];
  for (let i = 0; i < featureRows.length; i += 1) {
    const meta = featureRows[i];
    const feats = processed[i];
    const line = [
      ...metaCols.map((c) => csvEscape(meta[c])),
      ...ALL_FEATURE_NAMES.map((n) => csvEscape(feats[n])),
    ].join(',');
    lines.push(line);
  }

  fs.writeFileSync(out, lines.join('\n'), 'utf8');
  const manifest = {
    feature_schema_version: FEATURE_SCHEMA_VERSION,
    rows: featureRows.length,
    columns: header.length,
    feature_count: ALL_FEATURE_NAMES.length,
    money_columns: moneyColumns.length,
    binary_columns: binaryColumns.length,
    output: out,
    generated_at: new Date().toISOString(),
  };
  const manifestPath = out.replace(/\.csv$/i, '.manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  console.log('Wrote', out);
  console.log('Manifest', manifestPath);
  console.log(manifest);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
