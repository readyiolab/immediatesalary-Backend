/**
 * Document content hashing + cross-user collision detection.
 */
const crypto = require('crypto');
const db = require('../../config/database');
const TABLES = require('../../config/tables');

function hashBuffer(buf) {
  if (!buf || !Buffer.isBuffer(buf)) return null;
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function hashString(value) {
  if (!value) return null;
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

/**
 * Look for the same content hash on another user's documents.
 * Checks residence proofs (content_hash column when present).
 */
async function findContentHashCollision(userId, contentHash, { excludeId = null } = {}) {
  if (!contentHash || !userId) return null;
  try {
    const params = [contentHash, userId];
    let sql = `SELECT id, user_id, loan_application_id FROM ${TABLES.RESIDENCE_PROOFS}
               WHERE content_hash = ? AND user_id != ?`;
    if (excludeId) {
      sql += ' AND id != ?';
      params.push(excludeId);
    }
    sql += ' LIMIT 1';
    const [row] = await db.queryAll(sql, params);
    return row || null;
  } catch (err) {
    // Column may not exist yet
    if (/content_hash/i.test(err.message)) return null;
    console.warn('[DocumentIntegrity] collision check:', err.message);
    return null;
  }
}

module.exports = {
  hashBuffer,
  hashString,
  findContentHashCollision,
};
