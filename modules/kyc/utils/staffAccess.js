/**
 * Normalize admin JWT role for permission checks (operations_manager, etc.)
 */
function normalizeStaffRole(user = {}) {
  return String(user.role_code || user.role || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_');
}

/** Step 4 selfie: upload, face match, liveness, email retake link */
const SELFIE_STAFF_ROLES = [
  'super_admin',
  'org_admin',
  'admin',
  'credit_manager',
  'underwriter',
  'operations',
  'operations_manager',
  'telecaller',
  'approver',
];

function staffRoleAllowed(req, allowedRoles) {
  if (!req.user?.isAdmin) return false;
  const role = normalizeStaffRole(req.user);
  const allowed = allowedRoles.map((r) =>
    String(r).trim().toLowerCase().replace(/\s+/g, '_')
  );
  if (allowed.includes(role)) return true;
  return role === 'org_admin' && allowed.includes('super_admin');
}

function assertStaffAccess(req, res, allowedRoles, message = 'Unauthorized action') {
  if (!staffRoleAllowed(req, allowedRoles)) {
    const { errorResponse } = require('../../../utils/common/helpers');
    errorResponse(res, message, 403);
    return false;
  }
  return true;
}

const FILLABLE_DIGIO_STATUSES = ['draft', 'pending_eligibility'];

async function assertDigioStaffAction(req, { applicationId, userId, allowBankVerify = false } = {}) {
  if (!req.user?.isAdmin) {
    const err = new Error('Unauthorized action');
    err.statusCode = 403;
    throw err;
  }

  const db = require('../../../config/database');
  const TABLES = require('../../../config/tables');

  let app = null;
  if (applicationId) {
    app = await db.select(
      TABLES.LOAN_APPLICATIONS,
      'id, user_id, application_status, assigned_to, locked_by, credit_assigned_to, esign_status, esign_completed_at',
      'id = ?',
      [applicationId]
    );
  } else if (userId) {
    app = await db.query(
      `SELECT id, user_id, application_status, assigned_to, locked_by, credit_assigned_to, esign_status, esign_completed_at
       FROM ${TABLES.LOAN_APPLICATIONS}
       WHERE user_id = ?
       ORDER BY id DESC
       LIMIT 1`,
      [userId]
    );
  }

  if (app) {
    const s = String(app.application_status || '').toLowerCase();
    const esignStatus = String(app.esign_status || '').toLowerCase();
    const isEsignCompleted =
      esignStatus === 'completed' ||
      Boolean(app.esign_completed_at) ||
      ['esign_completed', 'mandate_pending', 'payment_pending', 'disbursed', 'closed', 'defaulted'].includes(s);

    if (isEsignCompleted && !allowBankVerify) {
      const err = new Error(
        'Case is locked: Customer has completed e-sign. KYC, personal details, and bank account cannot be edited, deleted, or modified.'
      );
      err.statusCode = 403;
      throw err;
    }
  }

  const role = normalizeStaffRole(req.user);
  if (['super_admin', 'org_admin', 'operations_manager', 'operations', 'underwriter', 'admin'].includes(role)) {
    return true;
  }

  const { assertCreditManagerAccess } = require('../../admin/services/allocation/creditAllocationService');

  if (!app) {
    const err = new Error('Application not found');
    err.statusCode = 404;
    throw err;
  }

  if (role === 'telecaller') {
    if (!FILLABLE_DIGIO_STATUSES.includes(String(app.application_status || ''))) {
      const err = new Error('Telecallers can start Digitap KYC only while filling the application.');
      err.statusCode = 403;
      throw err;
    }
    const staffId = Number(req.user.id);
    if (Number(app.locked_by) !== staffId && Number(app.assigned_to) !== staffId) {
      const err = new Error('You can only run Digitap KYC on applications you have locked or assigned.');
      err.statusCode = 403;
      throw err;
    }
    return true;
  }

  if (role === 'credit_manager') {
    await assertCreditManagerAccess(app.id, req.user);
    return true;
  }

  const err = new Error('Unauthorized action');
  err.statusCode = 403;
  throw err;
}

module.exports = {
  normalizeStaffRole,
  staffRoleAllowed,
  assertStaffAccess,
  assertDigioStaffAction,
  FILLABLE_DIGIO_STATUSES,
  SELFIE_STAFF_ROLES,
};
