const db = require('../../config/database');

/**
 * Resolve admin role_id from JWT (fast) or DB fallback for legacy tokens.
 */
async function resolveAdminRoleId(req) {
  const fromToken = req.user?.roleId ?? req.user?.role_id;
  if (fromToken != null && fromToken !== '') {
    const parsed = parseInt(fromToken, 10);
    if (!Number.isNaN(parsed)) return parsed;
  }

  if (!req.user?.id) return null;

  const row = await db.query('SELECT role_id FROM tbl_admins WHERE id = ?', [req.user.id]);
  if (row?.role_id == null) return null;
  const parsed = parseInt(row.role_id, 10);
  return Number.isNaN(parsed) ? null : parsed;
}

function normalizeRoleCode(role) {
  return String(role || '').trim().toLowerCase().replace(/\s+/g, '_');
}

/** Super Admin and Admin share operational access. Role management stays Super Admin only. */
function isOperatorAdmin(role) {
  const code = normalizeRoleCode(role);
  return code === 'super_admin' || code === 'org_admin';
}

/**
 * Super Admin and Admin see all application statuses (no tbl_role_status_access filter).
 */
function isUnrestrictedAdminView(req, roleId = null) {
  const code = normalizeRoleCode(req?.user?.role_code || req?.user?.role);
  if (isOperatorAdmin(code)) return true;
  const id = roleId ?? req?.user?.roleId ?? req?.user?.role_id;
  if (id == null || id === '') return false;
  return parseInt(id, 10) === 1;
}

module.exports = { resolveAdminRoleId, isUnrestrictedAdminView, isOperatorAdmin, normalizeRoleCode };
