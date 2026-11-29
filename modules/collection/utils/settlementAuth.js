const db = require('../../../config/database');

const SETTLEMENT_CHECKER_ROLES = new Set(['super_admin', 'org_admin', 'operations_manager']);
const SETTLEMENT_MAKER_ROLES = new Set([
  'super_admin',
  'org_admin',
  'operations_manager',
  'collection_manager',
  'operations',
]);
const PENDING_COLLECTION_MIS_ROLES = new Set([
  'super_admin',
  'org_admin',
  'operations_manager',
  'operations',
  'collection_manager',
  'collection_executive',
  'underwriter',
]);
const COLLECTION_PUNCH_MAKER_ROLES = new Set([
  ...SETTLEMENT_MAKER_ROLES,
  'collection_executive',
]);

/** Managers may approve ordinary punches; elevated backdates/amounts need ops/org/super. */
const COLLECTION_PUNCH_CHECKER_ROLES = new Set([
  'super_admin',
  'org_admin',
  'operations_manager',
  'collection_manager',
]);

const COLLECTION_PUNCH_ELEVATED_CHECKER_ROLES = new Set([
  'super_admin',
  'org_admin',
  'operations_manager',
]);

function normalizeRoleCode(role) {
  return String(role || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_');
}

async function resolveAdminRoleCode(adminId, fallbackRole) {
  const normalized = normalizeRoleCode(fallbackRole);
  if (!adminId) return normalized || 'admin';

  try {
    const row = await db.query(
      `SELECT COALESCE(r.role_code, a.role) AS role_code
       FROM tbl_admins a
       LEFT JOIN tbl_roles r ON a.role_id = r.id
       WHERE a.id = ?`,
      [adminId]
    );
    return normalizeRoleCode(row?.role_code || fallbackRole);
  } catch {
    return normalized || 'admin';
  }
}

function isSettlementChecker(roleCode) {
  return SETTLEMENT_CHECKER_ROLES.has(normalizeRoleCode(roleCode));
}

function isSettlementMaker(roleCode) {
  return SETTLEMENT_MAKER_ROLES.has(normalizeRoleCode(roleCode));
}

function canDownloadPendingCollectionMis(roleCode) {
  return PENDING_COLLECTION_MIS_ROLES.has(normalizeRoleCode(roleCode));
}

function isCollectionPunchMaker(roleCode) {
  return COLLECTION_PUNCH_MAKER_ROLES.has(normalizeRoleCode(roleCode));
}

function isCollectionPunchChecker(roleCode) {
  return COLLECTION_PUNCH_CHECKER_ROLES.has(normalizeRoleCode(roleCode));
}

function isCollectionPunchElevatedChecker(roleCode) {
  return COLLECTION_PUNCH_ELEVATED_CHECKER_ROLES.has(normalizeRoleCode(roleCode));
}

module.exports = {
  SETTLEMENT_CHECKER_ROLES,
  SETTLEMENT_MAKER_ROLES,
  COLLECTION_PUNCH_MAKER_ROLES,
  COLLECTION_PUNCH_CHECKER_ROLES,
  COLLECTION_PUNCH_ELEVATED_CHECKER_ROLES,
  PENDING_COLLECTION_MIS_ROLES,
  normalizeRoleCode,
  resolveAdminRoleCode,
  isSettlementChecker,
  isSettlementMaker,
  canDownloadPendingCollectionMis,
  isCollectionPunchMaker,
  isCollectionPunchChecker,
  isCollectionPunchElevatedChecker,
};
