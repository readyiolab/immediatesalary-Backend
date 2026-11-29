/**
 * One-shot backfill: open leads of returning customers that are missing UAN data, references
 * or documents receive the reloan carry-forward (same rules as new reloan leads).
 * Safe to re-run: every carry-forward part skips data the lead already has.
 *
 * Usage: node scripts/backfill_reloan_carry_forward.js [--dry-run] [--limit=500]
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const db = require('../config/database');
const TABLES = require('../config/tables');
const { countPreviousLoans } = require('../utils/loan/loanQueryHelpers');
const {
  carryForwardReloanData,
  LOCKED_STATUSES,
} = require('../modules/loan/services/application/reloanCarryForwardService');

const DRY_RUN = process.argv.includes('--dry-run');
const limitArg = process.argv.find((arg) => arg.startsWith('--limit='));
const LIMIT = Math.max(1, parseInt(limitArg ? limitArg.split('=')[1] : '1000', 10) || 1000);

async function findCandidates() {
  const locked = [...LOCKED_STATUSES];
  return db.queryAll(
    `SELECT * FROM (
     SELECT la.id, la.user_id, la.lead_id, la.application_status,
            NOT EXISTS (SELECT 1 FROM tbl_uan_verifications uv WHERE uv.application_id = la.id) AS missing_uan,
            NOT EXISTS (SELECT 1 FROM ${TABLES.REFERENCE_DETAILS} rd WHERE rd.loan_application_id = la.id) AS missing_refs,
            EXISTS (
              SELECT 1 FROM ${TABLES.REFERENCE_DETAILS} rp
              WHERE rp.loan_application_id = la.id
                AND (rp.verification_status IS NULL OR rp.verification_status = 'pending')
            ) AS pending_refs,
            NOT EXISTS (SELECT 1 FROM ${TABLES.RESIDENCE_PROOFS} rp WHERE rp.loan_application_id = la.id) AS missing_residence,
            NOT EXISTS (
              SELECT 1 FROM ${TABLES.RESIDENCE_PROOFS} rp
              WHERE rp.loan_application_id = la.id
                AND rp.document_type IN ('aadhaar_front', 'aadhaar_card')
            ) AS missing_aadhaar_front,
            NOT EXISTS (
              SELECT 1 FROM ${TABLES.RESIDENCE_PROOFS} rp
              WHERE rp.loan_application_id = la.id
                AND rp.document_type IN ('aadhaar_back', 'aadhaar_card')
            ) AS missing_aadhaar_back,
            NOT EXISTS (SELECT 1 FROM ${TABLES.BANK_STATEMENTS} bs WHERE bs.loan_application_id = la.id) AS missing_bank,
            NOT EXISTS (SELECT 1 FROM ${TABLES.SALARY_SLIPS} ss WHERE ss.loan_application_id = la.id) AS missing_slips
     FROM ${TABLES.LOAN_APPLICATIONS} la
     WHERE la.application_status NOT IN (${locked.map(() => '?').join(',')})
       AND EXISTS (
         SELECT 1 FROM ${TABLES.LOAN_APPLICATIONS} prev
         WHERE prev.user_id = la.user_id AND prev.id != la.id
       )
     ) gaps
     WHERE missing_uan OR missing_refs OR pending_refs OR missing_residence
        OR missing_aadhaar_front OR missing_aadhaar_back OR missing_bank OR missing_slips
     ORDER BY id ASC
     LIMIT ${LIMIT}`,
    locked
  );
}

function missingParts(row) {
  return [
    Number(row.missing_uan) && 'uan',
    Number(row.missing_refs) && 'references',
    Number(row.pending_refs) && 'reference_verification',
    Number(row.missing_residence) && 'residence_proofs',
    Number(row.missing_aadhaar_front) && 'aadhaar_front',
    Number(row.missing_aadhaar_back) && 'aadhaar_back',
    Number(row.missing_bank) && 'bank_statement',
    Number(row.missing_slips) && 'salary_slips',
  ].filter(Boolean);
}

function describeResult(result) {
  if (result.skipped) return 'skipped (locked or not owned by user)';
  const uan = result.uan?.error ? `error: ${result.uan.error}` : result.uan ? 'copied' : 'none';
  const refs = result.references?.error
    ? `error: ${result.references.error}`
    : `copied=${result.references?.copied ?? 0} auto_verified=${result.references?.verified ?? 0}`;
  const docs = result.documents?.error
    ? `error: ${result.documents.error}`
    : `residence=${result.documents?.residenceProofs ?? 0} other=${result.documents?.otherDocuments ?? 0} ` +
      `bank=${result.documents?.bankStatements ?? 0} slips=${result.documents?.salarySlips ?? 0}`;
  return `uan=${uan} | refs ${refs} | docs ${docs}`;
}

async function run() {
  const rows = (await findCandidates()) || [];
  console.log(`[ReloanBackfill] ${DRY_RUN ? 'DRY RUN — ' : ''}open leads with gaps and an earlier lead: ${rows.length}`);

  const totals = { returning: 0, processed: 0, uan: 0, references: 0, documents: 0, errors: 0 };

  for (const row of rows) {
    const previousLoans = await countPreviousLoans(row.user_id);
    if (!previousLoans) continue;
    totals.returning += 1;

    const label = `${row.lead_id || `#${row.id}`} (app ${row.id}, user ${row.user_id}, ${row.application_status})`;
    const missing = missingParts(row);

    if (DRY_RUN) {
      console.log(`[ReloanBackfill] would process ${label}: missing ${missing.join(', ')}`);
      continue;
    }

    const result = await carryForwardReloanData(row.user_id, row.id);
    totals.processed += 1;
    if (result.uan && !result.uan.error) totals.uan += 1;
    if (result.references?.copied > 0 || result.references?.verified > 0) totals.references += 1;
    const docs = result.documents || {};
    if (!docs.error && !docs.alreadyCarried &&
        (docs.residenceProofs || docs.otherDocuments || docs.bankStatements || docs.salarySlips)) {
      totals.documents += 1;
    }
    if (result.uan?.error || result.references?.error || docs.error) totals.errors += 1;
    console.log(`[ReloanBackfill] ${label}: ${describeResult(result)}`);
  }

  console.log(
    `[ReloanBackfill] returning-customer leads=${totals.returning}` +
      (DRY_RUN
        ? ' (dry run, nothing written)'
        : ` processed=${totals.processed} uan_copied=${totals.uan} refs_filled=${totals.references} ` +
          `docs_filled=${totals.documents} with_errors=${totals.errors}`)
  );
  process.exit(0);
}

run().catch((err) => {
  console.error('[ReloanBackfill] failed:', err.message);
  process.exit(1);
});
