const {
  applicationCache,
  disbursementService,
  applicationQueryService,
  assignmentService,
  userService,
  axios,
  db,
  documentController,
  ledgerService,
  kycService,
  successResponse,
  createdResponse,
  errorResponse,
  serverError,
  getClientIpAddress,
  sanitizeSearchQuery,
  setAdminAuthCookies,
  clearAdminAuthCookies,
  clearAuthCookies,
  resolveAdminRefreshToken,
  authService,
  loanService,
  clearCache,
  clearApplicationStakeholderCaches,
  resolveAdminRoleId,
  isUnrestrictedAdminView,
  customerHistoryService,
  creditAllocationService,
  creditManagerReportService,
  underwriterAllocationService,
  opsAllocationService,
  hideCustomerMobile,
  canDownloadMis,
  canFillApplication,
  maskCustomerMobileFields,
  staffRole,
  resolveApplicationRef,
  sendServiceError,
  assertStaffAppAccess
} = require('./adminControllerShared');
const TABLES = require('../../../config/tables');
const { staffRoleAllowed, assertDigioStaffAction } = require('../../kyc/utils/staffAccess');
const { logAdminActivity } = require('../services/shared/shared');

/** At most once per window — list reads must not await assignment writes. */
const LIST_AUTO_ASSIGN_THROTTLE_MS = 90_000;
let listAutoAssignInFlight = false;
let listAutoAssignLastRunAt = 0;

function scheduleListAutoAssign(assignedBy = 0) {
  const now = Date.now();
  if (listAutoAssignInFlight) return;
  if (now - listAutoAssignLastRunAt < LIST_AUTO_ASSIGN_THROTTLE_MS) return;
  listAutoAssignInFlight = true;
  listAutoAssignLastRunAt = now;
  setTimeout(async () => {
    try {
      const { healReturnedCreditManagerAssignments } = require('../services/workflow/workflowReviewService');
      await healReturnedCreditManagerAssignments().catch((e) =>
        console.error('[CreditAssign] heal returned CM failed:', e.message)
      );
      await creditAllocationService.autoAssignCreditManagers(0).catch((e) =>
        console.error('[CreditAssign] list catch-up failed:', e.message)
      );
      await underwriterAllocationService.autoAssignUnderwriters(assignedBy).catch((e) =>
        console.error('[UWAssign] list catch-up failed:', e.message)
      );
      await opsAllocationService.autoAssignOpsManagers(assignedBy).catch((e) =>
        console.error('[OpsAssign] list catch-up failed:', e.message)
      );
    } finally {
      listAutoAssignInFlight = false;
    }
  }, 1500);
}

exports.assignApplication = async (req, res) => {
  try {
    const { id } = req.params;
    const { adminId } = req.body; // Target admin to assign to
    const assignedBy = req.user.id;

    const result = await assignmentService.assignApplication(id, adminId, assignedBy);

    await clearCache(req.user.id, { shared: false });
    await clearCache(adminId, { shared: false });

    return successResponse(res, 'Application assigned successfully', result);
  } catch (error) {
    return serverError(res, error);
  }
};

exports.assignBatchApplications = async (req, res) => {
  try {
    const { adminId, count, status } = req.body;
    const assignedBy = req.user.id;

    const result = await assignmentService.assignBatchApplications(adminId, count, status, assignedBy);

    await clearCache(req.user.id, { shared: false });
    await clearCache(adminId, { shared: false });

    return successResponse(res, 'Batch assign successful', result);
  } catch (error) {
    return serverError(res, error);
  }
};

exports.autoAssignApplications = async (req, res) => {
  try {
    const { status } = req.body;
    const assignedBy = req.user.id;

    const result = await assignmentService.autoAssignApplications(status, assignedBy);
    await clearCache(req.user.id, { shared: false });
    return successResponse(res, 'Auto-assignment successful', result);
  } catch (error) {
    return serverError(res, error);
  }
};

exports.reassignTelecallerApplications = async (req, res) => {
  try {
    const { applicationIds, adminId } = req.body || {};
    const assignedBy = req.user.id;
    const result = await assignmentService.reassignTelecallerApplications(applicationIds, adminId, assignedBy);
    await clearCache(req.user.id, { shared: false });
    if (adminId) await clearCache(adminId, { shared: false });
    return successResponse(res, 'Telecaller leads reassigned', result);
  } catch (error) {
    if (error?.statusCode) {
      return errorResponse(res, error.message, error.statusCode);
    }
    return serverError(res, error);
  }
};

exports.lockApplication = async (req, res) => {
  try {
    const { id } = req.params;
    const adminId = req.user.id;
    const role = req.user.role;
    const result = await assignmentService.lockApplication(id, adminId, role);
    if (role === 'telecaller') {
      applicationCache.clearApplicationDetailCache(id);
    }
    return successResponse(res, 'Application locked', result);
  } catch (error) {
    if (error.message.includes('ALREADY_LOCKED') || error.message.includes('currently being handled by')) {
      return errorResponse(res, error.message.replace('ALREADY_LOCKED: ', ''), 409);
    }
    return serverError(res, error);
  }
};

exports.unlockApplication = async (req, res) => {
  try {
    const { id } = req.params;
    const adminId = req.user.id;
    const role = req.user.role;
    const result = await assignmentService.unlockApplication(id, adminId);
    if (role === 'telecaller') {
      applicationCache.clearApplicationDetailCache(id);
    }
    return successResponse(res, 'Application unlocked', result);
  } catch (error) {
    return serverError(res, error);
  }
};

exports.ensureAssistedToken = async (req, res) => {
  try {
    const applicationRef = req.params.applicationId || req.params.id;
    const result = await assignmentService.ensureAssistedToken(applicationRef, req.user || {});
    applicationCache.clearApplicationDetailCache(result.applicationId);
    return successResponse(res, 'Assisted fill token ready', result);
  } catch (error) {
    if (error.message === 'Application not found') {
      return errorResponse(res, error.message, 404);
    }
    if (error.statusCode === 403 || String(error.message || '').includes('Only Telecallers')) {
      return errorResponse(res, error.message, 403);
    }
    if (
      error.message.includes('Assisted fill is only available') ||
      error.message.includes('Failed to create assisted fill token')
    ) {
      return errorResponse(res, error.message, 400);
    }
    return serverError(res, error);
  }
};

exports.reassignStagnantApplications = async (req, res) => {
  try {
    const result = await assignmentService.reassignStagnantApplications();
    return successResponse(res, 'SLA Cleanup completed', result);
  } catch (error) {
    return serverError(res, error);
  }
};

exports.submitAssistedApplication = async (req, res) => {
  try {
    const adminId = req.user.id;
    if (!canFillApplication(req.user)) {
      return errorResponse(res, 'Only Telecallers can fill or create the customer application.', 403);
    }
    // Body: { userId, loanAmount, tenureDays, purpose }
    const result = await assignmentService.submitAssistedApplication(adminId, req.body);
    // Clear cache for current admin
    await clearCache(adminId);
    return successResponse(res, 'Assisted application submitted successfully', result);
  } catch (error) {
    if (error.message === 'You do not have access to this application') {
      return errorResponse(res, error.message, 403);
    }
    return serverError(res, error);
  }
};

// ==========================================
// USERS MANAGEMENT
// ==========================================
exports.getAllUsers = async (req, res) => {
  try {
    const filters = { ...req.query };
    if (filters.search) filters.search = sanitizeSearchQuery(filters.search);
    const result = await userService.getAllUsers(filters);
    if (hideCustomerMobile(req.user) && result) {
      return successResponse(res, 'Users fetched', maskCustomerMobileFields(result, req.user));
    }
    return successResponse(res, 'Users fetched', result);
  } catch (error) {
    return serverError(res, error);
  }
};

exports.getUsersInProgress = async (req, res) => {
  try {
    const result = await userService.getUsersInProgress(req.query);
    return successResponse(res, 'Users in progress fetched', result);
  } catch (error) {
    return serverError(res, error);
  }
};

exports.getUserDetails = async (req, res) => {
  try {
    const { userId } = req.params;
    const result = await userService.getUserDetails(userId);
    if (hideCustomerMobile(req.user) && result) {
      return successResponse(res, 'User details fetched', maskCustomerMobileFields(result, req.user));
    }
    return successResponse(res, 'User details fetched', result);
  } catch (error) {
    if (error.message.includes('not found')) {
      return errorResponse(res, error.message, 404);
    }
    return serverError(res, error);
  }
};

exports.updateUserStatus = async (req, res) => {
  try {
    const { userId } = req.params;
    const { status, reason } = req.body;
    const adminId = req.user.id;
    const ipAddress = getClientIpAddress(req);
    const result = await userService.updateUserStatus(userId, status, reason, adminId, ipAddress);
    return successResponse(res, 'User status updated', result);
  } catch (error) {
    if (error.message.includes('not found') || error.message.includes('Cannot modify')) {
      return errorResponse(res, error.message, error.message.includes('not found') ? 404 : 400);
    }
    return serverError(res, error);
  }
};

// ==========================================
// LOAN APPLICATIONS MANAGEMENT
// ==========================================
exports.getAllLoanApplications = async (req, res) => {
  try {
    // Get roleId from authenticated admin (from JWT)
    // roleId=1 is super_admin, they see all. Others are filtered by role.
    const roleId = await resolveAdminRoleId(req);
    const roleCode = String(req.user.role_code || req.user.role || '').toLowerCase();

    const filters = {
      ...req.query,
      roleId: isUnrestrictedAdminView(req, roleId) ? null : roleId,
      roleCode,
    };
    if (filters.search) filters.search = sanitizeSearchQuery(filters.search);
    // Never block list/filter reads on assignment catch-up
    scheduleListAutoAssign(req.user.id);
    if (roleCode === 'credit_manager' && !isUnrestrictedAdminView(req, roleId)) {
      // Credit managers see their assigned applications plus shared closed/rejected/disbursed cases.
      filters.credit_assigned_to = req.user.id;
      // Closed, rejected, and disbursed loans are shared across CMs for read-only review.
      filters.include_closed_credit_cases = true;
    } else if (roleCode === 'underwriter') {
      // Portfolio All apps: do not force assignment. My queue passes underwriter_assigned_to / assigned=me.
      const assignedQ = String(req.query.assigned || '').toLowerCase();
      if (req.query.underwriter_assigned_to || assignedQ === 'me') {
        filters.underwriter_assigned_to = req.user.id;
      }
    } else if (roleCode === 'operations_manager' || roleCode === 'operations') {
      // Portfolio All apps: do not force assignment. My queue passes ops_assigned_to / assigned=me.
      const assignedQ = String(req.query.assigned || '').toLowerCase();
      if (req.query.ops_assigned_to || assignedQ === 'me') {
        filters.ops_assigned_to = req.user.id;
      }
    }

    const bucketRaw = String(filters.bucket || filters.credit_bucket || '').trim().toLowerCase();
    const { BUCKET_CODES } = require('../services/allocation/creditBucketClassifier');
    if (bucketRaw && BUCKET_CODES.includes(bucketRaw)) {
      if (roleCode === 'credit_manager') {
        const creditBucketAdminService = require('../services/allocation/creditBucketAdminService');
        const flags = await creditBucketAdminService.getCreditManagerBucketFlags(req.user.id);
        if (!flags[bucketRaw]) {
          return successResponse(res, 'Applications fetched', {
            applications: [],
            pagination: {
              page: parseInt(filters.page, 10) || 1,
              limit: parseInt(filters.limit, 10) || 20,
              total: 0,
              totalPages: 0,
            },
          });
        }
      }
      filters.credit_bucket = bucketRaw;
    } else {
      delete filters.credit_bucket;
      delete filters.bucket;
    }

    let countsPromise = null;
    if (req.query.includeCounts === 'true') {
      const portfolioNoAssign =
        (roleCode === 'credit_manager' && !filters.credit_assigned_to) ||
        ((roleCode === 'operations_manager' || roleCode === 'operations') && !filters.ops_assigned_to) ||
        (roleCode === 'underwriter' && !filters.underwriter_assigned_to);
      const countAdminId = portfolioNoAssign ? null : req.user.id;
      countsPromise = applicationQueryService.getApplicationCountsByStatus(roleId, countAdminId);
      countsPromise.catch(() => {});
    }

    const result = await applicationQueryService.getAllLoanApplications(filters);
    if (hideCustomerMobile(req.user) && result?.applications) {
      result.applications = maskCustomerMobileFields(result.applications, req.user);
    }

    if (countsPromise) {
      result.statusCounts = await countsPromise;
    }
    
    return successResponse(res, 'Applications fetched', result);
  } catch (error) {
    return serverError(res, error);
  }
};

exports.getApplicationCounts = async (req, res) => {
  try {
    const roleId = await resolveAdminRoleId(req);
    const roleCode = String(req.user.role_code || req.user.role || '').toLowerCase();
    const assignedQ = String(req.query.assigned || '').toLowerCase();
    const scopeOpsMine =
      (roleCode === 'operations_manager' || roleCode === 'operations') &&
      (req.query.ops_assigned_to || assignedQ === 'me');
    const scopeUwMine =
      roleCode === 'underwriter' &&
      (req.query.underwriter_assigned_to || assignedQ === 'me');
    let adminId = req.user.id;
    if (
      isUnrestrictedAdminView(req, roleId) ||
      ((roleCode === 'operations_manager' || roleCode === 'operations') && !scopeOpsMine) ||
      (roleCode === 'underwriter' && !scopeUwMine)
    ) {
      adminId = null;
    }

    const result = await applicationQueryService.getApplicationCountsByStatus(roleId, adminId);
    return successResponse(res, 'Application counts fetched', result);
  } catch (error) {
    return serverError(res, error);
  }
};

exports.getAllUsersWithDetails = async (req, res) => {
  try {
    const result = await userService.getAllUsersWithDetails(req.query);
    return successResponse(res, 'Users with details fetched', result);
  } catch (error) {
    return serverError(res, error);
  }
};

exports.getUsersReadyToApply = async (req, res) => {
  try {
    const result = await userService.getUsersReadyToApply(req.query);
    return successResponse(res, 'Users ready to apply fetched', result);
  } catch (error) {
    return serverError(res, error);
  }
};

exports.getLoanApplicationDetails = async (req, res) => {
  try {
    const { applicationId } = req.params;
    const acquireLock = req.query.acquireLock === 'true';
    // Default include=credit so first paint needs one HTTP hop. Pass include=core to skip.
    const include = req.query.include != null ? req.query.include : 'credit';

    const detailsPromise = applicationQueryService.getLoanApplicationDetails(applicationId, { include });
    const lockPromise = acquireLock
      ? assignmentService.lockApplication(
          applicationId,
          req.user.id,
          req.user.role_code || req.user.role
        ).then((lockResult) => ({ ok: true, lockResult })).catch((lockError) => ({ ok: false, lockError }))
      : Promise.resolve(null);

    const [result, lockOutcome] = await Promise.all([detailsPromise, lockPromise]);
    await creditAllocationService.assertCreditManagerAccess(
      result.application?.id || applicationId,
      req.user,
      result.application,
      { readOnly: true }
    );

    if (lockOutcome) {
      if (lockOutcome.ok) {
        result.lockAcquired = lockOutcome.lockResult?.success === true;
        result.lockStatus = result.lockAcquired ? 'locked_by_me' : 'unlocked';
      } else {
        const lockError = lockOutcome.lockError;
        result.lockAcquired = false;
        if (String(lockError.message || '').startsWith('ALREADY_LOCKED')) {
          result.lockStatus = 'locked_by_other';
          result.lockMessage = lockError.message.replace(/^ALREADY_LOCKED:\s*/i, '');
        } else {
          console.warn(`[CombinedFetch] Lock failed for app ${applicationId}:`, lockError.message);
          result.lockStatus = 'lock_failed';
          result.lockMessage = lockError.message;
        }
      }
    }

    if (
      result.application?.locked_by &&
      String(result.application.locked_by) !== String(req.user.id) &&
      !result.lockMessage
    ) {
      const locker = result.application.locked_admin_name || 'another staff member';
      const when = result.application.locked_at ? ` (since ${result.application.locked_at})` : '';
      result.lockStatus = result.lockStatus || 'locked_by_other';
      result.lockMessage = `In progress — locked by ${locker}${when}`;
    }

    const payload = hideCustomerMobile(req.user)
      ? maskCustomerMobileFields(result, req.user)
      : result;

    return successResponse(res, 'Application details fetched', payload);
  } catch (error) {
    if (error.statusCode === 403) {
      return errorResponse(res, error.message, 403);
    }
    if (error.message === 'Application not found') {
      return errorResponse(res, error.message, 404);
    }
    return serverError(res, error);
  }
};

exports.getUnmaskedPan = async (req, res) => {
  try {
    const { id, applicationId } = req.params;
    const appRef = id || applicationId;
    await assertStaffAppAccess(req, appRef);
    const resolvedId = await resolveApplicationRef(appRef);
    const ipAddress = getClientIpAddress(req);
    const result = await applicationQueryService.getUnmaskedPan(resolvedId, req.user.id, ipAddress);
    return successResponse(res, 'Unmasked PAN fetched successfully', result);
  } catch (error) {
    if (error.statusCode === 403 || error.message.includes('not assigned') || error.message.includes('access')) {
      return errorResponse(res, error.message, 403);
    }
    if (error.message === 'Application or profile not found') {
      return errorResponse(res, error.message, 404);
    }
    return serverError(res, error);
  }
};

exports.getApplicationProgress = async (req, res) => {
  try {
    const { applicationId } = req.params;
    const app = await db.select('tbl_loan_applications', 'user_id', 'id = ?', [applicationId]);
    if (!app) {
      return errorResponse(res, 'Application not found', 404);
    }
    const result = await loanService.getApplicationProgress(app.user_id, applicationId);
    return successResponse(res, 'Application progress fetched', result);
  } catch (error) {
    if (error.message === 'Application not found') {
      return errorResponse(res, error.message, 404);
    }
    return serverError(res, error);
  }
};

exports.getApplicationByToken = async (req, res) => {
  try {
    const { token } = req.params;
    const raw = String(token || '').trim();
    if (!raw || raw === 'null' || raw === 'undefined') {
      return errorResponse(res, 'Application not found or invalid token', 404);
    }
    if (!canFillApplication(req.user)) {
      return errorResponse(res, 'Only Telecallers can fill or create the customer application.', 403);
    }
    const application = await applicationQueryService.getApplicationByToken(raw);
    if (!application) {
      return errorResponse(res, 'Application not found or invalid token', 404);
    }

    // Automatic lock for telecallers. A lock held by someone else still returns the form.
    if (req.user.role_code === 'telecaller') {
      try {
        await assignmentService.lockApplication(application.application.id, req.user.id, req.user.role_code);
      } catch (lockError) {
        console.warn(`[AutoLock] Failed to lock application ${application.application.id}:`, lockError.message);
      }
    }

    let progress = null;
    try {
      progress = await loanService.getApplicationProgress(
        application.application.user_id,
        application.application.id
      );
    } catch (progressError) {
      console.warn(
        `[Fill] progress unavailable for ${application.application.id}:`,
        progressError.message
      );
    }

    return successResponse(res, 'Application details fetched', { ...application, progress });
  } catch (error) {
    if (error.message === 'You do not have access to this application') {
      return errorResponse(res, error.message, 403);
    }
    if (error.message === 'Application not found') {
      return errorResponse(res, error.message, 404);
    }
    return serverError(res, error);
  }
};

exports.updateLoanApplicationStatus = async (req, res) => {
  try {
    const { applicationId } = req.params;
    await assertStaffAppAccess(req, applicationId);
    const adminId = req.user.id;
    const ipAddress = getClientIpAddress(req);
    const roleCode = req.user.role_code || req.user.role;
    const result = await applicationQueryService.updateLoanApplicationStatus(
      applicationId,
      req.body,
      adminId,
      ipAddress,
      roleCode
    );

    const newStatus = req.body.status;
    const appMeta = await db.select(TABLES.LOAN_APPLICATIONS, 'user_id', 'id = ?', [applicationId]);
    const userId = result?.userId || appMeta?.user_id || result?.application?.user_id;

    await clearCache(adminId);
    if (userId) await clearCache(userId);
    await clearCache('analytics_shared');

    return successResponse(res, 'Application status updated', {
      ...result,
      application_status: result?.application_status || newStatus
    });
  } catch (error) {
    const msg = String(error.message || '');
    if (msg.includes('not found')) {
      return errorResponse(res, error.message, 404);
    }
    if (/permission denied|not authorized|unauthorized/i.test(msg)) {
      return errorResponse(res, error.message, 403);
    }
    if (msg.includes('terminal state')) {
      return errorResponse(res, error.message, 403);
    }
    if (
      /invalid status|strict gate|cannot transition|validation|cannot disburse|cannot move|open digio|open digitap|selfie verification|aadhaar ekyc|bank account is not|pan is not|risk engine/i.test(
        msg
      )
    ) {
      return errorResponse(res, error.message, 400);
    }
    return serverError(res, error);
  }
};

exports.updateUPIId = async (req, res) => {
  try {
    const { applicationId } = req.params;
    const { upiId } = req.body;
    const adminId = req.user.id;

    const result = await disbursementService.updateUPIId(applicationId, upiId, adminId);
    
    // Clear cache
    await clearCache(adminId);
    
    return successResponse(res, 'UPI ID updated successfully', result);
  } catch (error) {
    if (error.message.includes('not found')) {
      return errorResponse(res, error.message, 404);
    }
    if (error.message.includes('terminal application')) {
       return errorResponse(res, error.message, 403);
    }
    return serverError(res, error);
  }
};

const BANK_EDIT_ROLES = ['admin', 'super_admin', 'operations', 'operations_manager', 'credit_manager', 'underwriter'];

exports.updateDisbursalBankDetails = async (req, res) => {
  try {
    if (!staffRoleAllowed(req, BANK_EDIT_ROLES)) {
      return errorResponse(res, 'You do not have permission to change bank details', 403);
    }
    const { applicationId } = req.params;
    const { ifsc_code, account_number } = req.body || {};
    const result = await disbursementService.updateDisbursalBankDetails(
      applicationId,
      { ifscCode: ifsc_code, accountNumber: account_number },
      req.user.id
    );
    return successResponse(res, result.message, result);
  } catch (error) {
    if (error.message.includes('not found')) {
      return errorResponse(res, error.message, 404);
    }
    if (error.message.includes('terminal state')) {
      return errorResponse(res, error.message, 403);
    }
    if (/IFSC|Account number|Provide IFSC/.test(error.message)) {
      return errorResponse(res, error.message, 400);
    }
    return serverError(res, error);
  }
};

exports.initiateDisbursement = async (req, res) => {
  try {
    const { applicationId } = req.params;
    const adminId = req.user.id;

    // STRICT RULE: Only Operations Manager can disburse
    const admin = await db.query(
      'SELECT r.role_name, r.role_code FROM tbl_admins a JOIN tbl_roles r ON a.role_id = r.id WHERE a.id = ?',
      [adminId]
    );

    const roleCode = admin?.role_code;
    const roleName = admin?.role_name;

    // Only Operations / Underwriter / Super Admin can queue for disbursal sheet
    if (
      roleCode !== 'operations' &&
      roleCode !== 'operations_manager' &&
      roleCode !== 'super_admin' &&
      roleCode !== 'org_admin' &&
      roleCode !== 'underwriter'
    ) {
      return errorResponse(res, `Permission denied: Only Operations / Underwriter can initiate disbursement. You are: ${roleName}`, 403);
    }

    const ipAddress = getClientIpAddress(req);
    const result = await disbursementService.initiateDisbursement(applicationId, adminId, ipAddress);

    // Clear cache immediately for both admin and user
    await clearCache(adminId);
    if (result?.userId || result?.application?.user_id) {
      await clearCache(result?.userId || result?.application?.user_id);
    }

    return successResponse(res, 'Queued for disbursal sheet', result);
  } catch (error) {
    if (error.message.includes('not found') || error.message.includes('Cannot disburse') || error.message.includes('must be') || error.message.includes('Permission Denied') || error.message.includes('No bank details') || error.message.includes('not verified') || error.message.includes('e-Mandate')) {
      return errorResponse(res, error.message, error.message.includes('Permission') ? 403 : 400);
    }
    return serverError(res, error);
  }
};

exports.punchDisbursalByApplication = async (req, res) => {
  try {
    const { applicationId } = req.params;
    const adminId = req.user.id;
    const { bankReferenceNo, disbursalDate, remark } = req.body || {};

    const admin = await db.query(
      'SELECT r.role_name, r.role_code FROM tbl_admins a JOIN tbl_roles r ON a.role_id = r.id WHERE a.id = ?',
      [adminId]
    );
    const roleCode = admin?.role_code;
    const roleName = admin?.role_name;

    if (
      roleCode !== 'operations' &&
      roleCode !== 'operations_manager' &&
      roleCode !== 'super_admin' &&
      roleCode !== 'org_admin' &&
      roleCode !== 'underwriter'
    ) {
      return errorResponse(res, `Permission denied: Only Operations / Underwriter can punch disbursement. You are: ${roleName}`, 403);
    }

    const ipAddress = getClientIpAddress(req);
    const result = await disbursementService.punchDisbursalByApplication(applicationId, adminId, {
      bankReferenceNo,
      disbursalDate,
      remark,
      ipAddress,
      skipRoleCheck: true,
    });

    await clearCache(adminId);
    if (result?.userId || result?.application?.user_id) {
      await clearCache(result?.userId || result?.application?.user_id);
    }

    return successResponse(res, 'Disbursement punched successfully', result);
  } catch (error) {
    if (
      error.message.includes('not found') ||
      error.message.includes('Cannot') ||
      error.message.includes('must be') ||
      error.message.includes('Permission') ||
      error.message.includes('e-Mandate') ||
      error.message.includes('reference') ||
      error.message.includes('UTR')
    ) {
      return errorResponse(res, error.message, error.message.includes('Permission') ? 403 : 400);
    }
    return serverError(res, error);
  }
};

// ==========================================
exports.getLoanAuditLogs = async (req, res) => {
  try {
    const { id } = req.params;
    const result = await applicationQueryService.getLoanAuditLogs(id, req.query);
    const include = String(req.query.include || '').split(',').map((part) => part.trim());
    if (include.includes('timeline')) {
      const statusAuditService = require('../../loan/services/journey/statusAuditService');
      const workflowReviewService = require('../services/workflow/workflowReviewService');
      const [statusHistory, workflowHistory] = await Promise.all([
        statusAuditService.getApplicationStatusHistory(id, { limit: req.query.limit || 20 }),
        workflowReviewService.getWorkflowHistory(id, { limit: 50 }),
      ]);
      result.statusHistory = statusHistory;
      result.workflowHistory = workflowHistory;
    }
    return successResponse(res, 'Loan audit logs fetched', result);
  } catch (error) {
    return serverError(res, error);
  }
};

exports.getApplicationStatusHistory = async (req, res) => {
  try {
    const { id } = req.params;
    const statusAuditService = require('../../loan/services/journey/statusAuditService');
    const history = await statusAuditService.getApplicationStatusHistory(id, {
      limit: req.query.limit || 50,
    });
    return successResponse(res, 'Status history fetched', { history });
  } catch (error) {
    return serverError(res, error);
  }
};

async function handleSectionFetch(req, res, fetchSection, message) {
  try {
    const applicationRef = req.params.applicationId || req.params.id;
    const applicationId = await assertStaffAppAccess(req, applicationRef);
    const data = await fetchSection(applicationId, req);
    return successResponse(res, message, data);
  } catch (error) {
    return sendServiceError(res, error);
  }
}

exports.getApplicationDocumentsSection = (req, res) => {
  const sectionService = require('../services/applications/applicationSectionService');
  const role = String(req.user?.role_code || req.user?.role || '').toLowerCase();
  const includeStatementPassword = [
    'credit_manager',
    'admin',
    'super_admin',
    'org_admin',
    'underwriter',
    'collection_manager',
    'collection_executive',
    'operations_manager',
    'operations',
    'telecaller',
  ].includes(role);
  return handleSectionFetch(
    req,
    res,
    (applicationId) => sectionService.getDocumentsSection(applicationId, { includeStatementPassword }),
    'Application documents fetched'
  );
};

exports.getApplicationKycSection = (req, res) => {
  const sectionService = require('../services/applications/applicationSectionService');
  return handleSectionFetch(req, res, async (applicationId, request) => {
    const data = await sectionService.getKycSection(applicationId, request);
    return hideCustomerMobile(request.user)
      ? maskCustomerMobileFields(data, request.user)
      : data;
  }, 'Application KYC fetched');
};

exports.getApplicationBankSection = (req, res) => {
  const sectionService = require('../services/applications/applicationSectionService');
  return handleSectionFetch(req, res, sectionService.getBankSection, 'Application bank details fetched');
};

exports.getApplicationJourneySection = (req, res) => {
  const sectionService = require('../services/applications/applicationSectionService');
  return handleSectionFetch(req, res, sectionService.getJourneySection, 'Application journey fetched');
};

exports.getApplicationLoanHistory = (req, res) => {
  const sectionService = require('../services/applications/applicationSectionService');
  return handleSectionFetch(req, res, sectionService.getLoanHistorySection, 'Customer loan history fetched');
};

exports.getApplicationCam = async (req, res) => {
  try {
    const applicationId = await assertStaffAppAccess(req, req.params.applicationId);
    const camService = require('../services/cam/camService');
    const data = await camService.getCam(applicationId);
    const { getCamLockState } = require('../services/cam/camLock');
    const role = String(req.user?.role_code || req.user?.role || '').toLowerCase();
    const app = await db.select(
      require('../../../config/tables').LOAN_APPLICATIONS,
      'application_status',
      'id = ?',
      [applicationId]
    );
    data.lock = getCamLockState(app?.application_status, role);
    return successResponse(res, 'Application CAM fetched', data);
  } catch (error) {
    return sendServiceError(res, error);
  }
};

exports.calculateApplicationCam = async (req, res) => {
  try {
    const role = String(req.user?.role_code || req.user?.role || '').toLowerCase();
    const allowed = ['credit_manager', 'underwriter', 'approver', 'super_admin', 'org_admin', 'admin', 'operations', 'operations_manager'];
    if (!allowed.includes(role)) {
      return errorResponse(res, 'Unauthorized to calculate CAM', 403);
    }
    const applicationId = await assertStaffAppAccess(req, req.params.applicationId);
    const camCalculateService = require('../services/cam/camCalculateService');
    const body = req.body || {};
    const result = await camCalculateService.calculateForApplication(
      applicationId,
      body.particulars || body,
      { honorRecommendedOverride: body.honorRecommendedOverride !== false }
    );
    return successResponse(res, 'CAM calculated', result);
  } catch (error) {
    return sendServiceError(res, error);
  }
};

exports.getApplicationCamVersion = async (req, res) => {
  try {
    const applicationId = await assertStaffAppAccess(req, req.params.applicationId);
    const camService = require('../services/cam/camService');
    const data = await camService.getCamVersion(applicationId, req.params.versionId);
    return successResponse(res, 'CAM version fetched', data);
  } catch (error) {
    return sendServiceError(res, error);
  }
};

exports.saveApplicationCam = async (req, res) => {
  try {
    const role = String(req.user?.role_code || req.user?.role || '').toLowerCase();
    const allowed = ['credit_manager', 'underwriter', 'approver', 'super_admin', 'org_admin', 'admin'];
    if (!allowed.includes(role)) {
      return errorResponse(res, 'Only Credit Manager, Underwriter, or Approver can save CAM', 403);
    }
    const applicationId = await assertStaffAppAccess(req, req.params.applicationId);
    const workflowReviewService = require('../services/workflow/workflowReviewService');
    const result = await workflowReviewService.saveCam(applicationId, req.body || {}, req.user.id);
    clearCache(req.user.id).catch(() => {});
    return successResponse(res, 'CAM saved', result);
  } catch (error) {
    return sendServiceError(res, error);
  }
};

exports.submitApplicationToUnderwriter = async (req, res) => {
  try {
    const role = String(req.user?.role_code || req.user?.role || '').toLowerCase();
    if (!['credit_manager', 'underwriter', 'approver', 'super_admin', 'org_admin', 'admin'].includes(role)) {
      return errorResponse(res, 'Only Credit Manager, Underwriter, or Approver can send CAM to Underwriter', 403);
    }
    const applicationId = await assertStaffAppAccess(req, req.params.applicationId);
    const workflowReviewService = require('../services/workflow/workflowReviewService');
    const result = await workflowReviewService.submitToUnderwriter(applicationId, req.user.id, req.body || {});
    await clearApplicationStakeholderCaches(applicationId, req.user.id);
    return successResponse(res, 'Submitted to underwriter', result);
  } catch (error) {
    return sendServiceError(res, error);
  }
};

exports.returnApplicationToCreditManager = async (req, res) => {
  try {
    const role = String(req.user?.role_code || req.user?.role || '').toLowerCase();
    if (!['underwriter', 'approver', 'super_admin', 'org_admin', 'admin'].includes(role)) {
      return errorResponse(res, 'Only Underwriter or Approver can return CAM to Credit Manager', 403);
    }
    const applicationId = await assertStaffAppAccess(req, req.params.applicationId);
    const workflowReviewService = require('../services/workflow/workflowReviewService');
    const result = await workflowReviewService.returnToCreditManager(applicationId, req.user.id, req.body || {});
    await clearApplicationStakeholderCaches(applicationId, req.user.id);
    return successResponse(res, 'Returned to Credit Manager', result);
  } catch (error) {
    return sendServiceError(res, error);
  }
};

exports.approveApplicationByUnderwriter = async (req, res) => {
  try {
    const role = String(req.user?.role_code || req.user?.role || '').toLowerCase();
    if (!['underwriter', 'approver', 'super_admin', 'org_admin', 'admin'].includes(role)) {
      return errorResponse(res, 'Only Underwriter or Approver can approve CAM', 403);
    }
    const applicationId = await assertStaffAppAccess(req, req.params.applicationId);
    const workflowReviewService = require('../services/workflow/workflowReviewService');
    const result = await workflowReviewService.approveByUnderwriter(applicationId, req.user.id, req.body || {});
    // Clear after write — handleClearCache on the route runs before the status update
    applicationCache.clearApplicationDetailCache(applicationId);
    await clearApplicationStakeholderCaches(applicationId, req.user.id);
    await clearCache(req.user.id);
    return successResponse(res, 'Underwriter approval recorded', result);
  } catch (error) {
    return sendServiceError(res, error);
  }
};

exports.getApplicationWorkflowHistory = async (req, res) => {
  try {
    const applicationId = await assertStaffAppAccess(req, req.params.applicationId);
    const workflowReviewService = require('../services/workflow/workflowReviewService');
    const limit = req.query?.limit;
    const rows = await workflowReviewService.getWorkflowHistory(applicationId, { limit });
    return successResponse(res, 'Workflow history fetched', { rows });
  } catch (error) {
    return sendServiceError(res, error);
  }
};

/**
 * 🏦 Verify Customer Bank Details via Penny Drop
 * Roles aligned with KYC digitap bank/verify (includes credit_manager).
 */
exports.verifyBankDetails = async (req, res) => {
  try {
    const { applicationId } = req.params;
    const adminId = req.user.id;

    const allowedRoles = [
      'admin',
      'super_admin',
      'telecaller',
      'operations',
      'operations_manager',
      'credit_manager',
      'underwriter',
    ];
    if (!staffRoleAllowed(req, allowedRoles)) {
      return errorResponse(res, 'Unauthorized action', 403);
    }
    try {
      await assertDigioStaffAction(req, { applicationId, allowBankVerify: true });
    } catch (gateErr) {
      return errorResponse(res, gateErr.message || 'Unauthorized action', gateErr.statusCode || 403);
    }

    const result = await kycService.verifyPennyDrop(applicationId);

    // ✅ Audit Logging for Manual Bank Verification
    await logAdminActivity(
      adminId,
      'MANUAL_BANK_VERIFICATION',
      'tbl_disbursal_bank_details',
      applicationId, // Using applicationId as target since it's the primary ref here
      null, // userId is internal to PennyDrop logic
      { status: 'pending' },
      { status: result.status, matchScore: result.fuzzyMatchScore, requestId: result.requestId }
    ).catch(err => console.error('[Audit] Failed to log bank verification:', err));

    // Clear cache to reflect status update for both admin and user
    await clearCache(adminId);
    if (result?.userId) await clearCache(result.userId);

    if (result.status === 'success') {
      return successResponse(res, `Penny Drop Success! Match Score: ${result.fuzzyMatchScore}%`, result);
    } else {
      return errorResponse(res, `Account Verification Failed: ${result.message}`, 400);
    }
  } catch (error) {
    console.error('AdminController Error (verifyBankDetails):', error);
    return errorResponse(res, error.message || 'Failed to initiate bank verification', 400);
  }
};

exports.getLookupCities = async (req, res) => {
  try {
    const TABLES = require('../../../config/tables');
    const cities = await db.queryAll(
      `SELECT DISTINCT up.city AS city
       FROM ${TABLES.USER_PROFILES} up
       WHERE up.city IS NOT NULL AND up.city != ''
       ORDER BY up.city ASC
       LIMIT 200`
    );
    return successResponse(res, 'Cities fetched', { cities: (cities || []).map((c) => c.city) });
  } catch (error) {
    return serverError(res, error);
  }
};

exports.getLookupStates = async (req, res) => {
  try {
    const TABLES = require('../../../config/tables');
    const states = await db.queryAll(
      `SELECT DISTINCT up.state AS state
       FROM ${TABLES.USER_PROFILES} up
       WHERE up.state IS NOT NULL AND up.state != ''
       ORDER BY up.state ASC
       LIMIT 200`
    );
    return successResponse(res, 'States fetched', { states: (states || []).map((s) => s.state) });
  } catch (error) {
    return serverError(res, error);
  }
};

exports.getLookupCreditManagers = async (req, res) => {
  try {
    const TABLES = require('../../../config/tables');
    const managers = await db.queryAll(
      `SELECT a.id, a.full_name
       FROM ${TABLES.ADMINS} a
       INNER JOIN ${TABLES.ROLES} r ON r.id = a.role_id
       WHERE r.role_code = 'credit_manager'
         AND a.status = 'active'
       ORDER BY a.full_name ASC
       LIMIT 200`
    );
    return successResponse(res, 'Credit managers fetched', {
      creditManagers: (managers || []).map((m) => ({
        id: m.id,
        fullName: m.full_name,
      })),
    });
  } catch (error) {
    return serverError(res, error);
  }
};
