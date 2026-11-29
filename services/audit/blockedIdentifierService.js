/**
 * Admin CRUD for tbl_blocked_identifiers (Item 8 app IP/device/PAN blocks).
 */
const db = require('../../config/database');
const TABLES = require('../../config/tables');

const ALLOWED_TYPES = new Set(['ip', 'device_id', 'pan', 'bank_account', 'mobile', 'email']);

async function listBlockedIdentifiers({ type = null, activeOnly = true, limit = 100, offset = 0 } = {}) {
  const lim = Math.min(500, Math.max(1, Number(limit) || 100));
  const off = Math.max(0, Number(offset) || 0);
  const where = [];
  const params = [];
  if (activeOnly) {
    where.push('is_active = 1');
    where.push('(expires_at IS NULL OR expires_at > NOW())');
  }
  if (type && ALLOWED_TYPES.has(type)) {
    where.push('identifier_type = ?');
    params.push(type);
  }
  const sql = `
    SELECT id, identifier_type, identifier_value, reason, is_active, blocked_by, expires_at, created_at, updated_at
    FROM ${TABLES.BLOCKED_IDENTIFIERS}
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY id DESC
    LIMIT ? OFFSET ?
  `;
  params.push(lim, off);
  return db.queryAll(sql, params);
}

async function addBlockedIdentifier({ identifierType, identifierValue, reason, expiresAt = null }, adminId) {
  const type = String(identifierType || '').trim().toLowerCase();
  const value = String(identifierValue || '').trim();
  if (!ALLOWED_TYPES.has(type)) {
    throw new Error(`identifier_type must be one of: ${[...ALLOWED_TYPES].join(', ')}`);
  }
  if (!value) throw new Error('identifier_value is required');
  if (!reason || !String(reason).trim()) throw new Error('reason is required');

  const existing = await db.select(
    TABLES.BLOCKED_IDENTIFIERS,
    'id, is_active',
    'identifier_type = ? AND identifier_value = ?',
    [type, value]
  );

  if (existing) {
    await db.update(
      TABLES.BLOCKED_IDENTIFIERS,
      {
        reason: String(reason).trim().slice(0, 2000),
        is_active: 1,
        blocked_by: adminId || null,
        expires_at: expiresAt || null,
        updated_at: new Date(),
      },
      'id = ?',
      [existing.id]
    );
    return { id: existing.id, reactivated: true };
  }

  const result = await db.insert(TABLES.BLOCKED_IDENTIFIERS, {
    identifier_type: type,
    identifier_value: value,
    reason: String(reason).trim().slice(0, 2000),
    is_active: 1,
    blocked_by: adminId || null,
    expires_at: expiresAt || null,
  });
  return { id: result.insertId, reactivated: false };
}

async function deactivateBlockedIdentifier(id, adminId) {
  const row = await db.select(TABLES.BLOCKED_IDENTIFIERS, 'id', 'id = ?', [id]);
  if (!row) throw new Error('Blocked identifier not found');
  await db.update(
    TABLES.BLOCKED_IDENTIFIERS,
    {
      is_active: 0,
      updated_at: new Date(),
      blocked_by: adminId || null,
    },
    'id = ?',
    [id]
  );
  return { success: true, id };
}

module.exports = {
  ALLOWED_TYPES,
  listBlockedIdentifiers,
  addBlockedIdentifier,
  deactivateBlockedIdentifier,
};
