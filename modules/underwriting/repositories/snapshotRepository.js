const crypto = require('crypto');
const db = require('../../../config/database');
const TABLES = require('../../../config/tables');

function sha256(payload) {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return crypto.createHash('sha256').update(text).digest('hex');
}

/**
 * Insert-only. Reuses an existing row when the same application already stored this hash.
 * There is no update method: snapshots stay immutable.
 */
async function saveBureau({ loanApplicationId, userId, sourceRowId, rawPayload, provider, resultCode, fetchedAt }) {
  const hash = sha256(rawPayload);
  const existing = await db.select(
    TABLES.UW_BUREAU_SNAPSHOTS,
    'id',
    'loan_application_id = ? AND sha256 = ?',
    [loanApplicationId, hash]
  );
  if (existing) return { id: existing.id, sha256: hash, reused: true };
  const result = await db.insert(TABLES.UW_BUREAU_SNAPSHOTS, {
    loan_application_id: loanApplicationId,
    user_id: userId,
    source_row_id: sourceRowId || null,
    sha256: hash,
    raw_payload: typeof rawPayload === 'string' ? rawPayload : JSON.stringify(rawPayload),
    provider: provider || null,
    result_code: resultCode == null ? null : String(resultCode),
    fetched_at: fetchedAt || null,
  });
  return { id: result.insertId, sha256: hash, reused: false };
}

async function saveAa({ loanApplicationId, userId, sourceRowId, rawPayload, provider, fetchedAt }) {
  const hash = sha256(rawPayload);
  const existing = await db.select(
    TABLES.UW_AA_SNAPSHOTS,
    'id',
    'loan_application_id = ? AND sha256 = ?',
    [loanApplicationId, hash]
  );
  if (existing) return { id: existing.id, sha256: hash, reused: true };
  const result = await db.insert(TABLES.UW_AA_SNAPSHOTS, {
    loan_application_id: loanApplicationId,
    user_id: userId,
    source_row_id: sourceRowId || null,
    sha256: hash,
    raw_payload: typeof rawPayload === 'string' ? rawPayload : JSON.stringify(rawPayload),
    provider: provider || 'digitap_aa',
    fetched_at: fetchedAt || null,
  });
  return { id: result.insertId, sha256: hash, reused: false };
}

module.exports = { sha256, saveBureau, saveAa };
