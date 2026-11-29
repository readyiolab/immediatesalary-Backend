const { APPLICATION_STATUS } = require('../../../../config/constants');

const CAM_EDITABLE_STATUSES = new Set([
  APPLICATION_STATUS.SUBMITTED,
  APPLICATION_STATUS.UNDER_REVIEW,
  APPLICATION_STATUS.PENDING_ELIGIBILITY,
  APPLICATION_STATUS.PENDING_PD,
  APPLICATION_STATUS.RETURNED_TO_CREDIT_MANAGER,
]);

const CAM_SUBMITTED_LOCK_STATUSES = new Set([
  APPLICATION_STATUS.RECOMMENDED,
  APPLICATION_STATUS.APPROVED,
  APPLICATION_STATUS.OFFER_SENT,
]);

const SUBMIT_FROM_STATUSES = new Set([
  APPLICATION_STATUS.SUBMITTED,
  APPLICATION_STATUS.UNDER_REVIEW,
  APPLICATION_STATUS.PENDING_ELIGIBILITY,
  APPLICATION_STATUS.PENDING_PD,
  APPLICATION_STATUS.RETURNED_TO_CREDIT_MANAGER,
]);

const RETURN_FROM_STATUSES = new Set([
  APPLICATION_STATUS.RECOMMENDED,
  APPLICATION_STATUS.APPROVED,
  APPLICATION_STATUS.OFFER_SENT,
  APPLICATION_STATUS.OFFER_REJECTED,
]);

const APPROVE_FROM_STATUSES = new Set([
  APPLICATION_STATUS.RECOMMENDED,
]);

function normalizeRole(role) {
  return String(role || '').toLowerCase();
}

function isOverrideRole(role) {
  const r = normalizeRole(role);
  return r === 'super_admin' || r === 'org_admin' || r === 'admin';
}

/** Permanent CAM lock from THIS loan's journey status only (not esign_status alone). */
function isEsignCompleted(application, status) {
  const s = String(status || application?.application_status || '').toLowerCase();
  return ['esign_completed', 'mandate_pending', 'payment_pending', 'disbursed', 'closed', 'defaulted'].includes(s);
}

function getCamLockState(status, role, application = null) {
  const s = String(status || '').toLowerCase();
  const canOverride = isOverrideRole(role);

  if (s === APPLICATION_STATUS.DRAFT) {
    return {
      locked: true,
      canEdit: false,
      canOverride: false,
      lockKind: 'draft',
      reason: 'Application is in draft status. The customer must complete all required steps and submit the application before review and CAM processing.',
    };
  }

  if (isEsignCompleted(application, s)) {
    return {
      locked: true,
      canEdit: false,
      canOverride: false,
      lockKind: 'esign_completed',
      reason: 'Permanently locked: Customer has completed e-sign agreement',
    };
  }

  if (CAM_EDITABLE_STATUSES.has(s)) {
    return {
      locked: false,
      canEdit: ['credit_manager', 'underwriter', 'approver', 'super_admin', 'admin'].includes(normalizeRole(role)),
      canOverride,
      lockKind: null,
      reason: null,
    };
  }

  if (CAM_SUBMITTED_LOCK_STATUSES.has(s)) {
    return {
      locked: true,
      canEdit: false,
      canOverride,
      lockKind: 'submitted',
      reason: 'Locked — submitted to underwriter',
    };
  }

  return {
    locked: true,
    canEdit: false,
    canOverride,
    lockKind: 'customer_confirmed',
    reason: 'Locked after customer confirmation',
  };
}

function assertCamWritable(application, role, { overrideRemark, skipLock } = {}) {
  if (String(application?.application_status || '').toLowerCase() === APPLICATION_STATUS.DRAFT) {
    const err = new Error(
      'Cannot edit or save CAM: Application is in draft status and has not been submitted by the customer.'
    );
    err.statusCode = 400;
    throw err;
  }

  if (isEsignCompleted(application)) {
    const err = new Error(
      'Cannot edit CAM: The customer has completed e-sign. The loan agreement is signed and permanently locked against all edits and updates.'
    );
    err.statusCode = 403;
    throw err;
  }

  if (skipLock) {
    return { locked: false, override: false, lock: getCamLockState(application?.application_status, role, application) };
  }

  const lock = getCamLockState(application?.application_status, role, application);
  if (!lock.locked) {
    if (!lock.canEdit) {
      const err = new Error('Permission Denied: Only Credit Manager, Underwriter, or Approver can edit CAM at this stage.');
      err.statusCode = 403;
      throw err;
    }
    return { locked: false, override: false, lock };
  }

  if (lock.canOverride) {
    if (!String(overrideRemark || '').trim()) {
      const err = new Error(
        `${lock.reason}. Super Admin override requires a remark.`
      );
      err.statusCode = 403;
      throw err;
    }
    return { locked: true, override: true, lock };
  }

  const err = new Error(
    lock.lockKind === 'customer_confirmed'
      ? 'CAM is locked after customer confirmation. Only Super Admin can override.'
      : 'CAM is locked after submission to Underwriter. Return the case to Credit Manager to edit.'
  );
  err.statusCode = 403;
  throw err;
}

function assertStatusIn(application, allowed, actionLabel) {
  const current = application?.application_status;
  if (allowed.has(current)) return;
  const err = new Error(
    `Cannot ${actionLabel} from status '${current}'.`
  );
  err.statusCode = 400;
  throw err;
}

module.exports = {
  CAM_EDITABLE_STATUSES,
  CAM_SUBMITTED_LOCK_STATUSES,
  SUBMIT_FROM_STATUSES,
  RETURN_FROM_STATUSES,
  APPROVE_FROM_STATUSES,
  getCamLockState,
  assertCamWritable,
  assertStatusIn,
  isOverrideRole,
};
