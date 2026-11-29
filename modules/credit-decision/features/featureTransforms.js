/**
 * Runtime encoding for ordinal/band features.
 * Decision-time: never median-impute numerics (keep null → NOT_EVALUATED).
 * Training-export path uses applyTrainingPreprocess().
 */

const RISK_BAND = {
  VERY_LOW_RISK: 5,
  LOW_RISK: 4,
  MEDIUM_RISK: 3,
  HIGH_RISK: 2,
  VERY_HIGH_RISK: 1,
  NEGLIGIBLE: 5,
  LOW: 4,
  MEDIUM: 3,
  HIGH: 2,
  VERY_HIGH: 1,
};

const CIRCULAR_LEVEL = { LOW: 1, MEDIUM: 2, HIGH: 3 };

const ORDINAL_FEATURES = new Set([
  'debt_service_band_code',
  'financial_discipline_band_code',
  'recurring_band_code',
  'circular_risk_level',
  'bureau_score_band',
]);

function encodeBand(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const key = String(value).toUpperCase().replace(/\s+/g, '_');
  return RISK_BAND[key] ?? null;
}

function encodeCircular(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return CIRCULAR_LEVEL[String(value).toUpperCase()] ?? null;
}

/**
 * Encode ordinals in-place; coerce binaries to 0/1; leave numeric nulls alone.
 */
function applyRuntimeTransforms(features, availability) {
  const outF = { ...features };
  const outA = { ...availability };

  for (const [name, value] of Object.entries(outF)) {
    if (name.endsWith('_flag') || name.endsWith('_detected') || name.startsWith('has_') || name.startsWith('is_')) {
      if (value == null) {
        // Missing binary → 0 only when source was attempted? Keep unavailable.
        continue;
      }
      outF[name] = value ? 1 : 0;
      continue;
    }
    if (name === 'circular_risk_level') {
      const enc = encodeCircular(value);
      if (enc != null) {
        outF[name] = enc;
        outA[name] = outA[name] === 'unavailable' ? 'derived' : outA[name];
      }
      continue;
    }
    if (ORDINAL_FEATURES.has(name) || name.includes('band_code') || name.includes('_band')) {
      const enc = encodeBand(value);
      if (enc != null) {
        outF[name] = enc;
        outA[name] = outA[name] === 'unavailable' ? 'derived' : outA[name];
      }
    }
  }

  return { features: outF, availability: outA };
}

/**
 * Training-only: median impute numerics, missing binary → 0, p99 cap, log1p on money cols.
 */
function applyTrainingPreprocess(rows, { moneyColumns = [], binaryColumns = [] } = {}) {
  if (!rows.length) return rows;
  const keys = Object.keys(rows[0]);
  const medians = {};
  const p99 = {};

  for (const key of keys) {
    if (binaryColumns.includes(key)) continue;
    const vals = rows.map((r) => Number(r[key])).filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
    if (!vals.length) continue;
    medians[key] = vals[Math.floor(vals.length / 2)];
    p99[key] = vals[Math.min(vals.length - 1, Math.floor(vals.length * 0.99))];
  }

  return rows.map((row) => {
    const out = { ...row };
    for (const key of keys) {
      let v = out[key];
      if (binaryColumns.includes(key)) {
        out[key] = v == null || v === '' ? 0 : v ? 1 : 0;
        continue;
      }
      if (v == null || v === '' || !Number.isFinite(Number(v))) {
        v = medians[key] ?? 0;
      }
      v = Number(v);
      if (p99[key] != null && v > p99[key]) v = p99[key];
      if (moneyColumns.includes(key) && v >= 0) v = Math.log1p(v);
      out[key] = v;
    }
    return out;
  });
}

module.exports = {
  applyRuntimeTransforms,
  applyTrainingPreprocess,
  encodeBand,
  encodeCircular,
  RISK_BAND,
  CIRCULAR_LEVEL,
};
