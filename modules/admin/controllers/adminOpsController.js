const {
  userService,
  dlqService,
  documentService,
  settingsService,
  activityLogService,
  callLogService,
  dashboardService,
  adminAuthService,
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
  resolveAdminRoleId,
  isUnrestrictedAdminView,
  customerHistoryService,
  creditAllocationService,
  creditManagerReportService,
  hideCustomerMobile,
  canDownloadMis,
  canFillApplication,
  maskCustomerMobileFields,
  staffRole,
  resolveApplicationRef,
  sendServiceError,
  assertStaffAppAccess
} = require('./adminControllerShared');
const { publicLoanRef } = require('../../../utils/identity/customerIdentity');
const { clearApplicationStakeholderCaches } = require('../../../middleware/cacheMiddleware');
const { clearApplicationDetailCache, clearStatusCountsForAdmins } = require('../services/applications/applicationCache');
const { getDbTimestamp } = require('../../../utils/common/helpers');
const { APPLICATION_STATUS } = require('../../../config/constants');
const TABLES = require('../../../config/tables');
const config = require('../../../config/dotenvConfig');
const s3Service = require('../../../services/infra/s3Service');

// ==========================================
// DASHBOARD
// ==========================================
exports.getDashboardStats = async (req, res) => {
  try {
    const roleCode = String(req.user?.role_code || req.user?.role || '')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, '_');
    if (!['super_admin', 'admin', 'org_admin'].includes(roleCode)) {
      return errorResponse(res, 'Only Super Admin or Admin can view the main dashboard', 403);
    }
    const roleId = await resolveAdminRoleId(req);
    const result = await dashboardService.getDashboardStats(roleId, req.user.id);
    return successResponse(res, 'Dashboard stats fetched', result);
  } catch (error) {
    return serverError(res, error);
  }
};

exports.getTelecallerDashboardStats = async (req, res) => {
  try {
    const adminId = req.user.id;
    const result = await dashboardService.getTelecallerDashboardStats(adminId);
    return successResponse(res, 'Stats fetched', result);
  } catch (error) {
    return serverError(res, error);
  }
};

exports.logCall = async (req, res) => {
  try {
    const { applicationId, application_number, status, remarks, followUpDate, referenceId } = req.body || {};
    const adminId = req.user.id;
    const appRef = applicationId || application_number;

    if (!appRef) {
      return errorResponse(res, 'applicationId is required', 400);
    }
    if (!status) {
      return errorResponse(res, 'Call status is required', 400);
    }

    const id = await assertStaffAppAccess(req, appRef);
    const result = await callLogService.logCall(
      adminId,
      id,
      status,
      remarks,
      followUpDate,
      referenceId || null,
      req.file || null
    );
    // Clear cache for current admin so telecaller stats update immediately
    await clearCache(adminId);
    return successResponse(res, 'Call logged successfully', result);
  } catch (error) {
    if (error.message === 'Application not found') {
      return errorResponse(res, 'Application not found', 404);
    }
    if (
      error.message.includes('not allowed') ||
      error.message.includes('exceeds') ||
      error.message.includes('File content') ||
      error.message.includes('File type')
    ) {
      return errorResponse(res, error.message, 400);
    }
    return sendServiceError(res, error);
  }
};

exports.getProfile = async (req, res) => {
  try {
    const admin = await adminAuthService.getAdminProfile(req.user.id);
    return successResponse(res, 'Profile fetched', admin);
  } catch (error) {
    return serverError(res, error);
  }
};

exports.getMyShareLink = async (req, res) => {
  try {
    const cmShareLinkService = require('../services/allocation/cmShareLinkService');
    const data = await cmShareLinkService.getShareLinkForAdmin(req.user.id);
    return successResponse(res, 'Share link ready', data);
  } catch (error) {
    if (error.statusCode === 403 || error.statusCode === 404) {
      return errorResponse(res, error.message, error.statusCode);
    }
    return serverError(res, error);
  }
};

exports.listEmployeeReferralLinks = async (req, res) => {
  try {
    const employeeReferralLinkService = require('../services/employeeReferralLinkService');
    employeeReferralLinkService.assertAllowedRole(req.user);
    const links = await employeeReferralLinkService.listReferralLinks({
      from: req.query?.from,
      to: req.query?.to,
    });
    return successResponse(res, 'Employee referral links fetched', { links });
  } catch (error) {
    if (error.statusCode === 403) {
      return errorResponse(res, error.message, error.statusCode);
    }
    return serverError(res, error);
  }
};

exports.createEmployeeReferralLink = async (req, res) => {
  try {
    const employeeReferralLinkService = require('../services/employeeReferralLinkService');
    employeeReferralLinkService.assertAllowedRole(req.user);
    const link = await employeeReferralLinkService.createReferralLink({
      name: req.body?.name,
      adminId: req.user?.id,
    });
    return createdResponse(res, 'Referral link created', { link });
  } catch (error) {
    if (error.statusCode === 400 || error.statusCode === 403 || error.statusCode === 409) {
      return errorResponse(res, error.message, error.statusCode);
    }
    return serverError(res, error);
  }
};

exports.updateEmployeeReferralLink = async (req, res) => {
  try {
    const employeeReferralLinkService = require('../services/employeeReferralLinkService');
    employeeReferralLinkService.assertAllowedRole(req.user);
    const link = await employeeReferralLinkService.updateReferralLinkStatus(
      req.params.id,
      req.body?.status
    );
    return successResponse(res, 'Referral link updated', { link });
  } catch (error) {
    if (error.statusCode === 400 || error.statusCode === 403 || error.statusCode === 404) {
      return errorResponse(res, error.message, error.statusCode);
    }
    return serverError(res, error);
  }
};

exports.listEmployeeReferralApplications = async (req, res) => {
  try {
    const employeeReferralLinkService = require('../services/employeeReferralLinkService');
    employeeReferralLinkService.assertAllowedRole(req.user);
    const data = await employeeReferralLinkService.listReferralApplications(req.params.id, {
      status: req.query?.status,
      from: req.query?.from,
      to: req.query?.to,
      limit: req.query?.limit,
    });
    return successResponse(res, 'Referral applications fetched', data);
  } catch (error) {
    if (error.statusCode === 400 || error.statusCode === 403 || error.statusCode === 404) {
      return errorResponse(res, error.message, error.statusCode);
    }
    return serverError(res, error);
  }
};

exports.getAdmins = async (req, res) => {
  try {
    const { role } = req.query;
    const admins = await settingsService.getAdmins(role);
    return successResponse(res, 'Admins fetched', { admins });
  } catch (error) {
    return serverError(res, error);
  }
};

exports.getCallLogs = async (req, res) => {
  try {
    const { id } = req.params;
    await assertStaffAppAccess(req, id);
    const logs = await callLogService.getCallLogs(id);
    return successResponse(res, 'Call logs fetched', { logs });
  } catch (error) {
    return sendServiceError(res, error);
  }
};

exports.completeEsign = async (req, res) => {
  try {
    const { applicationId } = req.params;
    const { documentUrls } = req.body;
    const adminId = req.user.id;

    const admin = await db.query(
      'SELECT r.role_name FROM tbl_admins a JOIN tbl_roles r ON a.role_id = r.id WHERE a.id = ?',
      [adminId]
    );

    const roleName = admin?.role_name;
    const allowedRoles = ['Super Admin', 'Operations Manager', 'Admin', 'Credit Manager'];

    if (!allowedRoles.includes(roleName)) {
      return errorResponse(res, `Permission denied: Only ${allowedRoles.join(' or ')} can complete E-Sign. You are: ${roleName}`, 403);
    }

    const ipAddress = getClientIpAddress(req);
    const result = await documentService.completeEsign(applicationId, documentUrls, adminId, ipAddress);

    // Clear cache immediately for both admin and user
    await clearCache(adminId);
    if (result?.userId) await clearCache(result.userId);

    return successResponse(res, 'E-Sign completed. Application ready for disbursement.', result);
  } catch (error) {
    if (error.message.includes('not found') || error.message.includes('permission') || error.message.includes('Cannot complete') || error.message.includes('Video declaration')) {
      return errorResponse(res, error.message, 400);
    }
    return serverError(res, error);
  }
};

// ==========================================
// VIDEO DECLARATION MANAGEMENT (Strict Loan Journey)
// ==========================================

/**
 * 🟢🔴 Verify or Reject Video Declaration
 * Only Operation Manager can verify/reject
 */
exports.verifyVideoDeclaration = async (req, res) => {
  try {
    const { applicationId } = req.params;
    const { action, comment } = req.body; // action: 'accept' | 'reject', comment: string (required for reject)
    const adminId = req.user.id;

    // Check for Allowed Roles (Operations Manager or Super Admin)
    const admin = await db.query(
      'SELECT r.role_name, r.role_code FROM tbl_admins a JOIN tbl_roles r ON a.role_id = r.id WHERE a.id = ?',
      [adminId]
    );

    const roleCode = admin?.role_code;
    const roleName = admin?.role_name;
    const allowedRoles = ['super_admin', 'org_admin', 'admin', 'operations', 'operations_manager', 'credit_manager', 'underwriter', 'approver'];

    if (!allowedRoles.includes(roleCode)) {
      return errorResponse(res, `Permission denied: Only Operations, Credit Manager, Underwriter, or Approver can verify video declarations. You are: ${roleName}`, 403);
    }

    const ipAddress = getClientIpAddress(req);
    const result = await documentService.verifyVideoDeclaration(applicationId, action, comment, adminId, ipAddress);

    await Promise.all([
      clearCache(adminId),
      clearApplicationStakeholderCaches(applicationId, adminId),
    ]);
    clearApplicationDetailCache(applicationId);

    return successResponse(res, result.message, result);
  } catch (error) {
    if (error.message.includes('not found') || error.message.includes('Cannot verify') || error.message.includes('mandatory') || error.message.includes('Invalid action') || error.message.includes('No submitted')) {
      return errorResponse(res, error.message, 400);
    }
    return serverError(res, error);
  }
};

exports.uploadVideoDeclarationAdmin = async (req, res) => {
  try {
    const { applicationId } = req.params;
    await assertStaffAppAccess(req, applicationId);

    const adminId = req.user.id;
    const admin = await db.query(
      'SELECT r.role_name, r.role_code FROM tbl_admins a JOIN tbl_roles r ON a.role_id = r.id WHERE a.id = ?',
      [adminId]
    );
    const roleCode = admin?.role_code;
    const allowedRoles = ['super_admin', 'org_admin', 'admin', 'operations', 'operations_manager', 'credit_manager'];
    if (!allowedRoles.includes(roleCode)) {
      return errorResponse(
        res,
        `Permission denied: Only Credit Manager or Operations can upload video declarations. You are: ${admin?.role_name || roleCode}`,
        403
      );
    }

    const videoUrl = req.file ? req.file.path : req.body.videoUrl;
    if (!videoUrl) {
      return errorResponse(res, 'Upload failed: no video received. Please choose a video file (MP4, WebM, MOV, MPEG, 3GP, AVI, MKV, and similar).', 400);
    }

    const application = await db.select(TABLES.LOAN_APPLICATIONS, 'id, user_id', 'id = ?', [applicationId]);
    if (!application) {
      return errorResponse(res, 'Application not found', 404);
    }

    const result = await loanService.uploadVideoDeclaration(
      application.user_id,
      applicationId,
      videoUrl,
      { staffAssist: true }
    );

    await Promise.all([
      clearCache(adminId),
      clearApplicationStakeholderCaches(applicationId, adminId),
    ]);
    clearApplicationDetailCache(applicationId);

    return successResponse(res, 'Video declaration uploaded', {
      ...result,
      video_url: videoUrl,
    });
  } catch (error) {
    const msg = error.message || '';
    if (
      msg.includes('not found') ||
      msg.includes('Cannot upload') ||
      msg.includes('required') ||
      msg.includes('Unauthorized')
    ) {
      return errorResponse(res, msg, 400);
    }
    return sendServiceError(res, error);
  }
};

/**
 * 📋 Get all video declarations (for admin dashboard)
 */
exports.getVideoDeclarations = async (req, res) => {
  try {
    const result = await documentService.getVideoDeclarations(req.query);
    return successResponse(res, 'Video declarations fetched', result);
  } catch (error) {
    return serverError(res, error);
  }
};

// ACTIVITY LOGS
// ==========================================
exports.getActivityLogs = async (req, res) => {
  try {
    const result = await activityLogService.getActivityLogs(req.query);
    return successResponse(res, 'Activity logs fetched', result);
  } catch (error) {
    return serverError(res, error);
  }
};

exports.getUserActivityLogs = async (req, res) => {
  try {
    const result = await activityLogService.getUserActivityLogs(req.query);
    return successResponse(res, 'User activity logs fetched', result);
  } catch (error) {
    return serverError(res, error);
  }
};

// ==========================================
// DEAD LETTER QUEUE (DLQ)
// ==========================================
exports.getDLQLogs = async (req, res) => {
  try {
    const filters = {
      page: req.query.page || 1,
      limit: req.query.limit || 20,
      jobType: req.query.jobType,
      status: req.query.status
    };
    const result = await dlqService.getDLQLogs(filters);
    return successResponse(res, 'DLQ logs fetched', result);
  } catch (err) {
    return serverError(res, err);
  }
};

exports.retryDLQJob = async (req, res) => {
  try {
    const { id } = req.params;
    const adminId = req.user.id;
    const result = await dlqService.retryDLQJob(id, adminId);
    return successResponse(res, 'Job retried', result);
  } catch (err) {
    return serverError(res, err);
  }
};

exports.purgeDLQJob = async (req, res) => {
  try {
    const { id } = req.params;
    await dlqService.purgeDLQJob(id);
    return successResponse(res, 'Job purged successfully', { id });
  } catch (err) {
    return serverError(res, err);
  }
};

// ==========================================
// SETTINGS
// ==========================================
exports.getAllSettings = async (req, res) => {
  try {
    const result = await settingsService.getAllSettings();
    return successResponse(res, 'Settings fetched', result);
  } catch (error) {
    return serverError(res, error);
  }
};

exports.updateSettings = async (req, res) => {
  try {
    const { settings } = req.body;
    const adminId = req.user.id;
    const ipAddress = getClientIpAddress(req);
    await settingsService.updateSettings(settings, adminId, ipAddress);
    return successResponse(res, 'Settings updated');
  } catch (error) {
    if (error.message.includes('required') || error.message.includes('Payment Gateway')) {
      return errorResponse(res, error.message, 400);
    }
    return serverError(res, error);
  }
};

/** AutoCollect merchant credentials and configuration overview. */
exports.getPaymentGatewaySettings = async (req, res) => {
  try {
    const salt = config.easebuzzSalt || '';
    const maskedSalt = salt.length > 6 ? `${salt.slice(0, 3)}****${salt.slice(-3)}` : (salt ? '****' : '');
    return successResponse(res, 'Payment gateway settings fetched', {
      merchantKey: config.easebuzzMerchantKey || '',
      merchantSaltMasked: maskedSalt,
      hasMerchantSalt: Boolean(config.easebuzzSalt),
      env: config.nodeEnv || 'production',
      payBaseUrl: config.easebuzzAutoCollectBaseUrl || 'https://api.easebuzz.in',
      webhookUrl: `${String(process.env.API_PUBLIC_URL || '').replace(/\/$/, '')}/api/v1/payment/easebuzz/autocollect/webhook`,
      subMerchantId: config.easebuzzSubMerchantId || '',
      enabled: Boolean(config.easebuzzAutoCollectEnabled),
      mockMode: Boolean(config.easebuzzAutoCollectMockMode),
    });
  } catch (error) {
    return serverError(res, error);
  }
};

exports.updatePaymentGatewaySettings = async (req, res) => {
  return res.status(410).json({
    status: 0,
    success: false,
    message: 'Easebuzz AutoCollect credentials cannot be changed from the staff portal. Configure EASEBUZZ_* backend environment variables.',
  });
};

/**
 * Fetch Mandate List for Collection Desk.
 * Razorpay (production NACH): local tbl_mandate_registrations only.
 * Easebuzz (legacy): live AutoCollect API + local enrichment.
 * Endpoint: GET /admin/payment-gateway/mandates
 */
exports.getEasebuzzMandates = async (req, res) => {
  try {
    const {
      createdAt,
      createdAtStart,
      createdAtEnd,
      mandateId,
      mandateType,
      status,
      transactionId,
      umrn,
      pageSize,
      current,
      q,
    } = req.query;

    const resolveMandateStatus = (rawStatus, umrnValue) => {
      const s = String(rawStatus || '').toLowerCase().trim();
      if (['failed', 'rejected', 'expired', 'revoked', 'cancelled', 'dropped'].includes(s)) {
        return 'failed';
      }
      if (['registered', 'authorized', 'active', 'success', 'completed', 'confirmed'].includes(s)) {
        return 'registered';
      }
      if (
        umrnValue &&
        String(umrnValue).trim() !== '' &&
        String(umrnValue).trim().toLowerCase() !== 'pending'
      ) {
        return 'registered';
      }
      if (['initiated', 'pending', 'created', 'processing', 'in_process', 'in progress'].includes(s)) {
        return 'pending';
      }
      return 'unknown';
    };

    // --- Razorpay NACH (production): never call Easebuzz AutoCollect ---
    if (String(config.nachProvider || 'razorpay').toLowerCase() === 'razorpay') {
      const limit = Math.min(Math.max(parseInt(pageSize, 10) || 20, 1), 50);
      const page = Math.max(parseInt(current, 10) || 1, 1);
      const offset = (page - 1) * limit;
      const search =
        String(q || transactionId || mandateId || umrn || '')
          .trim()
          .slice(0, 80) || '';
      const statusFilter = String(status || '')
        .toLowerCase()
        .trim();

      const where = [`m.provider = 'razorpay'`];
      const params = [];

      if (statusFilter && statusFilter !== 'all') {
        if (statusFilter === 'registered') {
          where.push(
            `(m.status IN ('registered', 'authorized', 'active', 'confirmed') OR (m.umrn IS NOT NULL AND m.umrn <> '' AND LOWER(m.umrn) <> 'pending'))`
          );
        } else if (statusFilter === 'failed') {
          where.push(`m.status IN ('failed', 'rejected', 'expired', 'revoked', 'cancelled')`);
        } else if (statusFilter === 'pending') {
          where.push(`m.status IN ('initiated', 'pending', 'created', 'processing')`);
        } else {
          where.push(`m.status = ?`);
          params.push(statusFilter);
        }
      }

      if (search) {
        const like = `%${search}%`;
        where.push(`(
          m.nach_txn_id LIKE ? OR m.mandate_request_id LIKE ? OR m.umrn LIKE ? OR m.razorpay_token_id LIKE ?
          OR la.lead_id LIKE ? OR la.loan_account_number LIKE ?
          OR up.full_name LIKE ? OR u.mobile LIKE ?
        )`);
        params.push(like, like, like, like, like, like, like, like);
      }

      if (createdAtStart) {
        where.push(`DATE(m.created_at) >= ?`);
        params.push(createdAtStart);
      }
      if (createdAtEnd) {
        where.push(`DATE(m.created_at) <= ?`);
        params.push(createdAtEnd);
      }
      if (createdAt) {
        where.push(`DATE(m.created_at) = ?`);
        params.push(createdAt);
      }

      const whereSql = where.join(' AND ');
      const selectSql = `SELECT m.id, m.loan_application_id, m.user_id, m.nach_txn_id, m.mandate_request_id,
                  m.razorpay_token_id, m.razorpay_customer_id, m.provider,
                  m.status, m.mandate_amount, m.umrn, m.start_date, m.end_date, m.created_at,
                  m.last_status_sync_at, m.next_status_sync_at, m.last_status_sync_error,
                  COALESCE(la.loan_account_number, la.lead_id) AS application_no,
                  la.lead_id, la.loan_account_number, la.application_status, la.mandate_status, la.total_repayment_amount,
                  up.full_name AS user_name,
                  u.mobile AS user_phone,
                  u.email AS user_email,
                  b.account_number, b.ifsc_code, b.bank_name, b.account_holder_name,
                  r.id AS pending_repayment_id, r.amount AS pending_repayment_amount, r.due_date AS pending_due_date
           FROM ${TABLES.MANDATE_REGISTRATIONS} m
           INNER JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = m.loan_application_id
           LEFT JOIN ${TABLES.USERS} u ON u.id = m.user_id
           LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = m.user_id
           LEFT JOIN ${TABLES.DISBURSAL_BANK_DETAILS} b ON b.user_id = m.user_id AND b.is_primary = 1
           LEFT JOIN ${TABLES.REPAYMENTS} r ON r.id = (
             SELECT r2.id FROM ${TABLES.REPAYMENTS} r2
             WHERE r2.loan_application_id = m.loan_application_id
               AND r2.status IN ('pending', 'under_review', 'overdue')
             ORDER BY CASE WHEN DATE(r2.due_date) < CURDATE() THEN 0 ELSE 1 END, r2.due_date ASC, r2.id ASC
             LIMIT 1
           )
           WHERE ${whereSql}
           ORDER BY m.id DESC
           LIMIT ? OFFSET ?`;

      const localMandates = await db.queryAll(selectSql, [...params, limit, offset]);
      const mandateService = require('../../kyc/services/mandateService');
      const enrichedResults = [];
      let providerSyncError = null;

      for (const loc of localMandates || []) {
        const effectiveStatus = resolveMandateStatus(loc.status, loc.umrn);
        if (loc.id && effectiveStatus === 'registered' && loc.status !== 'registered') {
          try {
            await mandateService.applyProviderMandateStatus(loc, {
              status: 'registered',
              umrn: loc.umrn,
            });
          } catch (syncError) {
            providerSyncError =
              providerSyncError || `A confirmed mandate status could not be saved: ${syncError.message}`;
          }
        }
        enrichedResults.push({
          id: loc.nach_txn_id || `M_${loc.id}`,
          transaction_id: loc.nach_txn_id || loc.mandate_request_id,
          razorpay_token_id: loc.razorpay_token_id || null,
          razorpay_customer_id: loc.razorpay_customer_id || null,
          provider: 'razorpay',
          application_no: loc.application_no,
          loan_application_id: loc.loan_application_id,
          loan_status: loc.application_status,
          loan_mandate_status: loc.mandate_status || null,
          customer_name: loc.account_holder_name || loc.user_name || 'Customer',
          customer_phone: loc.user_phone || '',
          customer_email: loc.user_email || '',
          customer_account_number: loc.account_number || '',
          customer_ifsc: loc.ifsc_code || '',
          bank_name: loc.bank_name || '',
          amount: loc.mandate_amount || 0,
          mandate_amount: loc.mandate_amount || 0,
          pending_repayment_id: loc.pending_repayment_id || null,
          pending_repayment_amount: loc.pending_repayment_amount || 0,
          pending_due_date: loc.pending_due_date || null,
          last_status_sync_at: loc.last_status_sync_at || null,
          last_status_sync_error: loc.last_status_sync_error || null,
          status: effectiveStatus,
          umrn: loc.umrn || 'Pending',
          mandate_type: mandateType || 'ENACH',
          created_at: loc.created_at,
        });
      }

      const { dedupeMandatesByLoan } = require('../../../utils/mandate/mandateListDedupe');
      const dedupedResults = dedupeMandatesByLoan(enrichedResults);
      const hasNext = (localMandates || []).length >= limit;

      return successResponse(res, 'Razorpay eNACH mandates fetched successfully', {
        provider: 'razorpay',
        providerSyncError,
        results: dedupedResults,
        pagination: {
          hasNext,
          showing: {
            from: dedupedResults.length ? offset + 1 : 0,
            to: offset + dedupedResults.length,
          },
        },
      });
    }

    const easebuzzAutoCollectService = require('../../../services/payment/easebuzzAutoCollectService');
    let data;
    let providerSyncError = null;
    try {
      data = await easebuzzAutoCollectService.listMandates({
        createdAt,
        createdAtStart,
        createdAtEnd,
        mandateId,
        mandateType,
        status,
        transactionId,
        umrn,
        pageSize,
        current,
      });
    } catch (apiErr) {
      console.warn('[getEasebuzzMandates] Live API warning, falling back to local database:', apiErr.message);
      providerSyncError = apiErr.message || 'Easebuzz status service is temporarily unavailable.';
      data = { results: [] };
    }
    if (data?.status === 0 || data?.success === false || data?.error) {
      providerSyncError = data?.message || data?.error || 'Easebuzz status service returned an error.';
      data = { results: [] };
    }

    const liveList = Array.isArray(data)
      ? data
      : Array.isArray(data?.results)
      ? data.results
      : Array.isArray(data?.data?.results)
      ? data.data.results
      : Array.isArray(data?.data)
      ? data.data
      : [];

    // Scalable query optimization:
    // If liveList has items, only fetch database records for those specific IDs (O(1) indexed lookup).
    // If liveList is empty, fetch only the current page (LIMIT ? OFFSET ?) to prevent DB overload.
    let localMandates = [];
    try {
      if (liveList.length > 0) {
        const txnIds = [...new Set(liveList.map((x) => x.transaction_id || x.id).filter(Boolean))];
        const umrns = [...new Set(liveList.map((x) => x.umrn).filter(Boolean))];

        const conditions = [];
        const params = [];

        if (txnIds.length > 0) {
          conditions.push(`m.nach_txn_id IN (?) OR m.mandate_request_id IN (?)`);
          params.push(txnIds, txnIds);
          conditions.push(`m.easebuzz_mandate_id IN (?)`);
          params.push(txnIds);
        }
        if (umrns.length > 0) {
          conditions.push(`m.umrn IN (?)`);
          params.push(umrns);
        }

        if (conditions.length > 0) {
          localMandates = await db.queryAll(
            `SELECT m.id, m.loan_application_id, m.user_id, m.nach_txn_id, m.mandate_request_id, m.easebuzz_mandate_id,
                    m.status, m.mandate_amount, m.umrn, m.start_date, m.end_date, m.created_at,
                    m.last_status_sync_at, m.next_status_sync_at, m.last_status_sync_error,
                    COALESCE(la.loan_account_number, la.lead_id) AS application_no,
                    la.lead_id, la.loan_account_number, la.application_status, la.mandate_status, la.total_repayment_amount,
                    up.full_name AS user_name,
                    u.mobile AS user_phone,
                    u.email AS user_email,
                    b.account_number, b.ifsc_code, b.bank_name, b.account_holder_name,
                    r.id AS pending_repayment_id, r.amount AS pending_repayment_amount, r.due_date AS pending_due_date
             FROM ${TABLES.MANDATE_REGISTRATIONS} m
             INNER JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = m.loan_application_id
             LEFT JOIN ${TABLES.USERS} u ON u.id = m.user_id
             LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = m.user_id
             LEFT JOIN ${TABLES.DISBURSAL_BANK_DETAILS} b ON b.user_id = m.user_id AND b.is_primary = 1
             LEFT JOIN ${TABLES.REPAYMENTS} r ON r.id = (
               SELECT r2.id FROM ${TABLES.REPAYMENTS} r2
               WHERE r2.loan_application_id = m.loan_application_id
                 AND r2.status IN ('pending', 'under_review', 'overdue')
               ORDER BY CASE WHEN DATE(r2.due_date) < CURDATE() THEN 0 ELSE 1 END, r2.due_date ASC, r2.id ASC
               LIMIT 1
             )
             WHERE (${conditions.join(' OR ')})`,
            params
          );
        }
      } else {
        // Fallback: Paginated local records (Limit max 50 to ensure 0 database pressure)
        const limit = Math.min(Math.max(parseInt(pageSize, 10) || 20, 1), 50);
        const offset = Math.max((parseInt(current, 10) || 1) - 1, 0) * limit;

        localMandates = await db.queryAll(
          `SELECT m.id, m.loan_application_id, m.user_id, m.nach_txn_id, m.mandate_request_id, m.easebuzz_mandate_id,
                  m.status, m.mandate_amount, m.umrn, m.start_date, m.end_date, m.created_at,
                  m.last_status_sync_at, m.next_status_sync_at, m.last_status_sync_error,
                  COALESCE(la.loan_account_number, la.lead_id) AS application_no,
                  la.lead_id, la.loan_account_number, la.application_status, la.mandate_status, la.total_repayment_amount,
                  up.full_name AS user_name,
                  u.mobile AS user_phone,
                  u.email AS user_email,
                  b.account_number, b.ifsc_code, b.bank_name, b.account_holder_name,
                  r.id AS pending_repayment_id, r.amount AS pending_repayment_amount, r.due_date AS pending_due_date
           FROM ${TABLES.MANDATE_REGISTRATIONS} m
           INNER JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = m.loan_application_id
           LEFT JOIN ${TABLES.USERS} u ON u.id = m.user_id
           LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = m.user_id
           LEFT JOIN ${TABLES.DISBURSAL_BANK_DETAILS} b ON b.user_id = m.user_id AND b.is_primary = 1
           LEFT JOIN ${TABLES.REPAYMENTS} r ON r.id = (
             SELECT r2.id FROM ${TABLES.REPAYMENTS} r2
             WHERE r2.loan_application_id = m.loan_application_id
               AND r2.status IN ('pending', 'under_review', 'overdue')
             ORDER BY CASE WHEN DATE(r2.due_date) < CURDATE() THEN 0 ELSE 1 END, r2.due_date ASC, r2.id ASC
             LIMIT 1
           )
           WHERE m.provider = 'easebuzz'
           ORDER BY m.id DESC LIMIT ? OFFSET ?`,
          [limit, offset]
        );
      }
    } catch (dbErr) {
      console.warn('[getEasebuzzMandates] Local DB enrichment error:', dbErr.message);
      localMandates = [];
    }

    // Build a map of local loan data keyed by transaction_id, nach_txn_id, and umrn
    const localMap = new Map();
    for (const row of localMandates || []) {
      if (row.nach_txn_id) localMap.set(row.nach_txn_id, row);
      if (row.mandate_request_id) localMap.set(row.mandate_request_id, row);
      if (row.easebuzz_mandate_id) localMap.set(row.easebuzz_mandate_id, row);
      if (row.umrn) localMap.set(row.umrn, row);
    }

    // Use the same idempotent persistence path as callbacks and scheduled retries.
    const mandateService = require('../../kyc/services/mandateService');
    for (const item of liveList) {
      const match = localMap.get(item.transaction_id) || localMap.get(item.id) || localMap.get(item.umrn);
      if (!match) continue;
      try {
        const persisted = await mandateService.applyProviderMandateStatus(match, item);
        if (persisted) {
          match.status = persisted.status;
          match.umrn = persisted.umrn || match.umrn;
          match.last_status_sync_at = persisted.last_status_sync_at || new Date();
          match.last_status_sync_error = persisted.last_status_sync_error || null;
        }
      } catch (syncError) {
        providerSyncError = providerSyncError || `A live mandate status could not be saved: ${syncError.message}`;
        console.error(`[getEasebuzzMandates] Status persistence failed for mandate ${item.transaction_id || item.id}:`, syncError.message);
      }
    }

    // Merge live Easebuzz results with local loan application context
    const enrichedResults = liveList.map((item) => {
      const match = localMap.get(item.transaction_id) || localMap.get(item.id) || localMap.get(item.umrn) || {};
      const umrn = item.umrn || item.UMRN || match.umrn || null;
      const effectiveStatus = resolveMandateStatus(item.status || item.state || item.sub_status || match.status, umrn);

      return {
        ...item,
        status: effectiveStatus,
        umrn: umrn || 'Pending',
        application_no: match.application_no || null,
        loan_application_id: match.loan_application_id || null,
        loan_status: match.application_status || null,
        loan_mandate_status: match.mandate_status || null,
        mandate_amount: match.mandate_amount || item.amount || null,
        pending_repayment_id: match.pending_repayment_id || null,
        pending_repayment_amount: match.pending_repayment_amount || match.total_repayment_amount || 0,
        pending_due_date: match.pending_due_date || null,
        last_status_sync_at: match.last_status_sync_at || null,
        last_status_sync_error: match.last_status_sync_error || providerSyncError || null,
        bank_name: match.bank_name || null,
        customer_name: item.customer_name || match.account_holder_name || match.user_name || 'Customer',
        customer_phone: item.customer_phone || match.user_phone || '',
        customer_email: item.customer_email || match.user_email || '',
        customer_account_number: item.customer_account_number || match.account_number || '',
        customer_ifsc: item.customer_ifsc || match.ifsc_code || '',
        mandate_type: item.mandate_type || 'ENACH',
      };
    });

    // Supplement with local mandates (auto-resolving status to Registered if UMRN exists or registered)
    for (const loc of localMandates || []) {
      const alreadyIncluded = enrichedResults.some(
        (r) => r.transaction_id === loc.nach_txn_id || (loc.umrn && r.umrn === loc.umrn)
      );
      if (!alreadyIncluded) {
        const effectiveStatus = resolveMandateStatus(loc.status, loc.umrn);
        if (loc.id && effectiveStatus === 'registered' && loc.status !== 'registered') {
          try {
            await mandateService.applyProviderMandateStatus(loc, { status: 'registered', umrn: loc.umrn });
          } catch (syncError) {
            providerSyncError = providerSyncError || `A confirmed mandate status could not be saved: ${syncError.message}`;
            console.error(`[getEasebuzzMandates] Local mandate status persistence failed for #${loc.id}:`, syncError.message);
          }
        }
        enrichedResults.push({
          id: loc.nach_txn_id || `M_${loc.id}`,
          transaction_id: loc.nach_txn_id || loc.mandate_request_id,
          application_no: loc.application_no,
          loan_application_id: loc.loan_application_id,
          loan_status: loc.application_status,
          loan_mandate_status: loc.mandate_status || null,
          customer_name: loc.account_holder_name || loc.user_name || 'Customer',
          customer_phone: loc.user_phone || '',
          customer_email: loc.user_email || '',
          customer_account_number: loc.account_number || '',
          customer_ifsc: loc.ifsc_code || '',
          bank_name: loc.bank_name || '',
          amount: loc.mandate_amount || 0,
          mandate_amount: loc.mandate_amount || 0,
          pending_repayment_id: loc.pending_repayment_id || null,
          pending_repayment_amount: loc.pending_repayment_amount || 0,
          pending_due_date: loc.pending_due_date || null,
          last_status_sync_at: loc.last_status_sync_at || null,
          last_status_sync_error: loc.last_status_sync_error || providerSyncError || null,
          status: effectiveStatus,
          umrn: loc.umrn || 'Pending',
          mandate_type: 'ENACH',
          created_at: loc.created_at,
        });
      }
    }

    const { dedupeMandatesByLoan } = require('../../../utils/mandate/mandateListDedupe');
    const dedupedResults = dedupeMandatesByLoan(enrichedResults);

    return successResponse(res, 'Easebuzz eNACH mandates fetched successfully', {
      ...data,
      providerSyncError,
      results: dedupedResults,
    });
  } catch (error) {
    console.error('[getEasebuzzMandates] Error:', error.response?.data || error.message);
    const msg = error.response?.data?.message || error.message || 'Failed to fetch mandates';
    return errorResponse(res, msg, error.response?.status || 500);
  }
};

/**
 * Overdue-eligible eNACH collections for Payment Gateway.
 * Returns separate amount fields so repayment is never confused with mandate max.
 * GET /payment-gateway/overdue-collections
 */
exports.getOverdueMandateCollections = async (req, res) => {
  try {
    const moment = require('moment');
    const mandateService = require('../../kyc/services/mandateService');
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 200, 1), 500);

    const rows = await db.queryAll(
      `SELECT r.id AS repayment_id, r.loan_application_id, r.user_id, r.amount, r.due_date, r.status AS repayment_status,
              r.penalty_component, r.transaction_id AS repayment_txn_id,
              m.id AS mandate_id, m.status AS mandate_status, m.mandate_amount, m.umrn,
              m.nach_txn_id, m.mandate_request_id, m.easebuzz_mandate_id, m.provider,
              COALESCE(la.loan_account_number, la.lead_id) AS application_no,
              la.lead_id, la.loan_account_number, la.application_status, la.mandate_status AS app_mandate_status,
              up.full_name AS user_name,
              u.mobile AS user_phone,
              u.email AS user_email
       FROM ${TABLES.REPAYMENTS} r
       INNER JOIN ${TABLES.MANDATE_REGISTRATIONS} m
         ON m.loan_application_id = r.loan_application_id
        AND m.status = 'registered'
        AND m.provider = 'easebuzz'
       INNER JOIN ${TABLES.LOAN_APPLICATIONS} la
         ON la.id = r.loan_application_id
        AND la.application_status = 'disbursed'
       LEFT JOIN ${TABLES.USERS} u ON u.id = r.user_id
       LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = r.user_id
       WHERE r.status IN ('pending', 'under_review', 'overdue')
         AND r.due_date IS NOT NULL
         AND DATE(r.due_date) < CURDATE()
       ORDER BY r.due_date ASC, r.id ASC
       LIMIT ?`,
      [limit]
    );

    const items = [];
    let totalOutstanding = 0;
    let totalPenalties = 0;
    let totalEligibleDebit = 0;
    let totalRemainingCapacity = 0;
    let overCapCount = 0;

    for (const row of rows || []) {
      const breakdown = await mandateService.buildDebitBreakdown(
        {
          id: row.repayment_id,
          loan_application_id: row.loan_application_id,
          amount: row.amount,
          due_date: row.due_date,
          status: row.repayment_status,
          penalty_component: row.penalty_component,
        },
        { mandate_amount: row.mandate_amount, status: row.mandate_status }
      );

      if (!(breakdown.debitAmount > 0)) continue;

      const canCollect =
        breakdown.mandateMax <= 0 || breakdown.debitAmount <= breakdown.mandateMax;
      if (!canCollect) overCapCount += 1;

      totalOutstanding += breakdown.outstanding;
      totalPenalties += breakdown.penaltyAmount;
      if (canCollect) totalEligibleDebit += breakdown.debitAmount;
      if (breakdown.remainingCapacity != null && breakdown.remainingCapacity > 0) {
        totalRemainingCapacity += breakdown.remainingCapacity;
      }

      items.push({
        repaymentId: row.repayment_id,
        loanApplicationId: row.loan_application_id,
        applicationNo: row.application_no,
        leadId: row.lead_id,
        loanAccountNumber: row.loan_account_number,
        customerName: row.user_name,
        customerPhone: row.user_phone,
        customerEmail: row.user_email,
        dueDate: row.due_date ? moment(row.due_date).format('YYYY-MM-DD') : null,
        repaymentStatus: row.repayment_status,
        mandateId: row.mandate_id,
        mandateStatus: row.mandate_status,
        umrn: row.umrn,
        transactionId: row.nach_txn_id || row.mandate_request_id,
        // Separate amount fields — never label mandate max as EMI
        regularAmount: breakdown.regularAmount,
        penaltyAmount: breakdown.penaltyAmount,
        paidSoFar: breakdown.paidSoFar,
        outstanding: breakdown.outstanding,
        debitAmount: breakdown.debitAmount,
        mandateMax: breakdown.mandateMax,
        remainingCapacity: breakdown.remainingCapacity,
        daysOverdue: breakdown.daysOverdue,
        canCollect,
        overMandateCap: !canCollect,
      });
    }

    const metrics = {
      overdueCount: items.length,
      activeMandates: items.length,
      overCapCount,
      totalOutstanding: Math.round(totalOutstanding * 100) / 100,
      totalPenalties: Math.round(totalPenalties * 100) / 100,
      totalEligibleDebit: Math.round(totalEligibleDebit * 100) / 100,
      totalRemainingCapacity: Math.round(totalRemainingCapacity * 100) / 100,
    };

    return successResponse(res, 'Overdue eNACH collections loaded', { metrics, results: items });
  } catch (error) {
    console.error('[getOverdueMandateCollections] Error:', error.message);
    return errorResponse(res, error.message || 'Failed to load overdue collections', 500);
  }
};

/**
 * Sync Live Mandate Status from Easebuzz
 * Endpoint: POST /api/v1/admin/payment-gateway/mandates/:id/sync
 */
exports.syncEasebuzzMandateLive = async (req, res) => {
  try {
    const { id } = req.params;
    const { transactionId, umrn: reqUmrn } = req.body || {};
    const identifier = String(transactionId || id || reqUmrn || '').trim();
    if (!identifier) {
      return errorResponse(res, 'Mandate transaction_id or identifier is required', 400);
    }

    const local = await db.select(
      TABLES.MANDATE_REGISTRATIONS,
      '*',
      'id = ? OR nach_txn_id = ? OR mandate_request_id = ? OR umrn = ? OR easebuzz_mandate_id = ? ORDER BY id DESC LIMIT 1',
      [identifier, identifier, identifier, reqUmrn || identifier, identifier]
    );
    if (!local) return errorResponse(res, 'No local mandate matches this reference.', 404);

    const mandateService = require('../../kyc/services/mandateService');
    const synced = await mandateService.refreshMandateStatus(local.loan_application_id);
    const normalizedStatus = String(synced?.status || '').toLowerCase();
    if (!['registered', 'pending', 'failed'].includes(normalizedStatus)) {
      return errorResponse(res, 'Provider has not returned a confirmed mandate status yet. Retry shortly.', 502);
    }

    const providerLabel =
      String(local.provider || config.nachProvider || 'razorpay').toLowerCase() === 'razorpay'
        ? 'Razorpay'
        : 'Easebuzz';
    return successResponse(res, `Mandate status verified with ${providerLabel}: ${normalizedStatus}`, {
      transactionId: identifier,
      status: normalizedStatus,
      displayStatus: normalizedStatus === 'registered' ? 'Registered' : normalizedStatus === 'failed' ? 'Failed' : 'Pending',
      umrn: synced?.umrn || null,
      lastStatusSyncAt: synced?.last_status_sync_at || null,
      provider: local.provider || null,
    });
  } catch (error) {
    console.error(
      '[syncEasebuzzMandateLive] Error:',
      error.razorpay || error.response?.data || error.message
    );
    return errorResponse(
      res,
      error.message || 'Failed to sync mandate status',
      error.response?.status || error.statusCode || 500
    );
  }
};

/**
 * Mandate Creation S2S Flow (UPI Server-to-Server Seamless Flow)
 * Endpoint: POST /autocollect/v1/mandate/process/
 */
exports.createUpiMandateS2S = async (req, res) => {
  try {
    const {
      applicationId,
      accountHolderName,
      upiHandle,
      authMode = 'intent',
      amount = 1,
      email,
      phone,
      startDate,
      endDate,
      isIos = 'false',
    } = req.body;

    let customerName = accountHolderName;
    let customerEmail = email;
    let customerPhone = phone;
    let mandateAmount = Number(amount) || 1;

    // If an applicationId is passed, autofill any missing profile details
    if (applicationId) {
      try {
        const appRef = await resolveApplicationRef(applicationId);
        const app = await db.select('loan_applications', '*', 'id = ?', [appRef]);
        if (app) {
          const user = await db.select('users', '*', 'id = ?', [app.user_id]);
          const profile = await db.select('user_profiles', '*', 'user_id = ?', [app.user_id]);
          if (!customerName) {
            customerName = profile?.full_name || user?.name || 'Customer';
          }
          if (!customerEmail) {
            customerEmail = profile?.personal_email || profile?.office_email || user?.email;
          }
          if (!customerPhone) {
            customerPhone = user?.phone || profile?.mobile_number;
          }
          if (!amount && app.total_repayment_amount) {
            mandateAmount = Number(app.total_repayment_amount);
          }
        }
      } catch (lookupErr) {
        console.warn('[createUpiMandateS2S] Application lookup warning:', lookupErr.message);
      }
    }

    if (!customerEmail) {
      return errorResponse(res, 'Customer email is required for Easebuzz mandate creation.', 400);
    }
    if (!customerPhone) {
      return errorResponse(res, 'Customer phone number is required for Easebuzz mandate creation.', 400);
    }

    const cleanName = String(customerName || 'Customer')
      .replace(/[^A-Za-z\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 40) || 'Customer';

    const cleanPhone = String(customerPhone).replace(/\D/g, '').slice(-10);
    const txnId = `IR_UPI_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`.slice(0, 40);

    const easebuzzAutoCollectService = require('../../../services/payment/easebuzzAutoCollectService');

    // Step 1: Generate Seamless Access Key for UPI
    const accessResponse = await easebuzzAutoCollectService.generateAccessKey({
      transactionId: txnId,
      amount: mandateAmount,
      email: customerEmail,
      phone: cleanPhone,
      startDate: startDate || new Date(),
      endDate: endDate || new Date(Date.now() + 30 * 365 * 24 * 60 * 60 * 1000),
      frequency: 'as_presented',
      amountRule: 'MAX',
      paymentModes: ['UP'],
      requestType: 'SEAMLESS',
    });

    const accessKey = accessResponse?.data?.access_key || accessResponse?.access_key;
    if (!accessKey) {
      return errorResponse(res, accessResponse?.message || 'Failed to generate Easebuzz access key for UPI S2S flow.', 400);
    }

    // Step 2: Call S2S Mandate Process Endpoint
    const s2sResult = await easebuzzAutoCollectService.createUpiMandateS2S({
      accessKey,
      accountHolderName: cleanName,
      upiHandle: upiHandle || '',
      authMode,
      isIos,
    });

    return successResponse(res, 'UPI Mandate S2S initiated successfully', {
      transactionId: txnId,
      accessKey,
      ...s2sResult,
    });
  } catch (error) {
    console.error('[createUpiMandateS2S] Error:', error.response?.data || error.message);
    const msg = error.response?.data?.message || error.message || 'Failed to initiate UPI mandate S2S';
    return errorResponse(res, msg, error.response?.status || 500);
  }
};

/**
 * Initiate an eNACH debit request (presentment)
 * Endpoint: POST /autocollect/v1/mandate/presentment/
 */
exports.initiateEasebuzzDebit = async (req, res) => {
  try {
    const {
      repaymentId,
      transactionId,
      amount,
      presentmentDate,
    } = req.body;

    const mandateService = require('../../kyc/services/mandateService');
    const easebuzzAutoCollectService = require('../../../services/payment/easebuzzAutoCollectService');
    const enachCollectionSettingsService = require('../../kyc/services/enachCollectionSettingsService');
    const settings = await enachCollectionSettingsService.getSettings();
    if (!enachCollectionSettingsService.canManualPresent(settings)) {
      return errorResponse(res, 'Manual eNACH presentation is disabled by collection settings.', 403);
    }

    // If repaymentId is provided, use the core lending debit service that handles penalties, part payments, and audit logs
    if (repaymentId) {
      const result = await mandateService.presentDebit(repaymentId, {
        initiationMode: 'manual',
        adminId: req.admin?.id || req.user?.id || null,
        settings,
      });
      return successResponse(res, 'eNACH debit presentment submitted successfully for loan EMI', result);
    }

    if (!transactionId) {
      return errorResponse(res, 'Mandate transaction ID or Repayment ID is required.', 400);
    }
    if (!amount || Number(amount) < 1) {
      return errorResponse(res, 'Debit amount must be at least 1 INR.', 400);
    }

    // Cap check against stored mandate authorization ceiling when raw amount path is used
    const localMandate = await db.select(
      TABLES.MANDATE_REGISTRATIONS,
      '*',
      'nach_txn_id = ? OR mandate_request_id = ? OR umrn = ? ORDER BY id DESC LIMIT 1',
      [transactionId, transactionId, transactionId]
    );
    if (localMandate) {
      const status = String(localMandate.status || '').toLowerCase();
      if (!['registered', 'authorized', 'active', 'success', 'completed'].includes(status)) {
        return errorResponse(res, `Mandate is ${status || 'inactive'}. Re-initiate customer e-mandate before collecting.`, 400);
      }
      const mandateMax = Math.max(0, Number(localMandate.mandate_amount || 0));
      if (mandateMax > 0 && Number(amount) > mandateMax) {
        return errorResponse(
          res,
          `Debit ₹${Number(amount)} exceeds mandate authorization ceiling ₹${mandateMax}. Ask the customer to re-authorize e-mandate for a higher ceiling.`,
          400
        );
      }
    }

    const localProvider = String(localMandate?.provider || config.nachProvider || 'razorpay').toLowerCase();
    if (localProvider === 'razorpay') {
      return errorResponse(
        res,
        'Razorpay eNACH debits require a pending EMI (repaymentId). Use a loan with a pending EMI or collect manually via payment link.',
        400
      );
    }
    if (localProvider === 'manual') {
      return errorResponse(
        res,
        'This mandate was manually verified without a provider token, so auto-debit cannot be presented. Collect manually via payment link, UPI, or bank transfer.',
        400
      );
    }

    const mrn = `DR_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`.slice(0, 40);
    const result = await easebuzzAutoCollectService.initiateDebit({
      transactionId,
      merchantRequestNumber: mrn,
      amount: Number(amount),
      mandateType: 'ENACH',
      presentmentDate: presentmentDate || easebuzzAutoCollectService.defaultPresentmentDate(),
    });

    return successResponse(res, 'eNACH debit request initiated successfully', result);
  } catch (error) {
    console.error(
      '[initiateEasebuzzDebit] Error:',
      error.razorpay || error.response?.data || error.message
    );
    const msg = error.response?.data?.message || error.message || 'Failed to initiate debit request';
    return errorResponse(res, msg, error.response?.status || error.statusCode || 500);
  }
};

/**
 * Bulk initiate eNACH debit requests
 * Endpoint: POST /payment-gateway/debits/bulk-initiate
 */
exports.bulkInitiateEasebuzzDebits = async (req, res) => {
  try {
    const { items = [], presentmentDate } = req.body;
    if (!Array.isArray(items) || items.length === 0) {
      return errorResponse(res, 'No loan mandates selected for bulk collection.', 400);
    }

    const mandateService = require('../../kyc/services/mandateService');
    const easebuzzAutoCollectService = require('../../../services/payment/easebuzzAutoCollectService');
    const enachCollectionSettingsService = require('../../kyc/services/enachCollectionSettingsService');
    const settings = await enachCollectionSettingsService.getSettings();
    if (!enachCollectionSettingsService.canManualPresent(settings)) {
      return errorResponse(res, 'Manual eNACH presentation is disabled by collection settings.', 403);
    }

    const results = { total: items.length, success: 0, failed: 0, details: [] };
    const adminId = req.admin?.id || req.user?.id || null;

    for (const item of items) {
      try {
        if (item.repaymentId) {
          const presented = await mandateService.presentDebit(item.repaymentId, {
            initiationMode: 'manual',
            adminId,
            settings,
          });
          results.success += 1;
          results.details.push({
            id: item.repaymentId,
            applicationNo: item.applicationNo,
            customerName: item.customerName,
            amount: item.amount || presented?.debitAmount,
            status: 'submitted',
            expectedDebitDate: presented?.expectedDebitDate || null,
            ref: presented?.merchantTxnId || presented?.debitId,
          });
        } else if (item.transactionId && item.amount) {
          if (String(config.nachProvider || 'razorpay').toLowerCase() === 'razorpay') {
            results.failed += 1;
            results.details.push({
              id: item.transactionId,
              applicationNo: item.applicationNo,
              customerName: item.customerName,
              status: 'failed',
              error: 'Razorpay eNACH debits require a pending EMI (repaymentId).',
            });
            continue;
          }
          const mrn = `DR_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`.slice(0, 40);
          await easebuzzAutoCollectService.initiateDebit({
            transactionId: item.transactionId,
            merchantRequestNumber: mrn,
            amount: Number(item.amount),
            mandateType: 'ENACH',
            presentmentDate:
              presentmentDate ||
              item.presentmentDate ||
              easebuzzAutoCollectService.defaultPresentmentDate(),
          });
          results.success += 1;
          results.details.push({
            id: item.transactionId,
            applicationNo: item.applicationNo,
            customerName: item.customerName,
            amount: item.amount,
            status: 'submitted',
            ref: mrn,
          });
        } else {
          results.failed += 1;
          results.details.push({
            id: item.repaymentId || item.transactionId,
            applicationNo: item.applicationNo,
            customerName: item.customerName,
            status: 'failed',
            error: 'Missing repayment or mandate reference',
          });
        }
      } catch (err) {
        results.failed += 1;
        results.details.push({
          id: item.repaymentId || item.transactionId,
          applicationNo: item.applicationNo,
          customerName: item.customerName,
          status: 'failed',
          error: err.message,
        });
      }
    }

    return successResponse(res, `Bulk collection processed: ${results.success} presented, ${results.failed} failed`, results);
  } catch (error) {
    console.error('[bulkInitiateEasebuzzDebits] Error:', error.message);
    return errorResponse(res, error.message || 'Bulk debit initiation failed', 500);
  }
};

/**
 * Cancel a single pending eNACH presentment (does not revoke mandate/UMRN).
 * POST /payment-gateway/debits/cancel
 */
exports.cancelEasebuzzDebit = async (req, res) => {
  try {
    const {
      repaymentId,
      merchantRequestNumber,
      reason,
      forceLocalVoid,
      confirmPastPresentmentDate,
    } = req.body || {};
    const mandateService = require('../../kyc/services/mandateService');
    const adminId = req.admin?.id || req.user?.id || null;

    let resolvedRepaymentId = repaymentId ? Number(repaymentId) : null;
    if (!resolvedRepaymentId && merchantRequestNumber) {
      const row = await db.select(
        TABLES.REPAYMENTS,
        'id',
        'transaction_id = ? OR transaction_id = ? OR easebuzz_debit_id = ? ORDER BY id DESC LIMIT 1',
        [
          String(merchantRequestNumber),
          `${String(merchantRequestNumber)}_CANCELLED`,
          String(merchantRequestNumber),
        ]
      );
      resolvedRepaymentId = row?.id || null;
    }
    if (!resolvedRepaymentId) {
      return errorResponse(res, 'repaymentId or merchantRequestNumber is required', 400);
    }
    if (!reason || String(reason).trim().length < 5) {
      return errorResponse(res, 'A remark/reason of at least 5 characters is required to cancel a presentment.', 400);
    }

    const result = await mandateService.cancelPresentment(resolvedRepaymentId, {
      adminId,
      reason: String(reason).trim(),
      source: 'admin_manual',
      forceLocalVoid: forceLocalVoid === true,
      confirmPastPresentmentDate: confirmPastPresentmentDate === true,
      autoLocalVoidOnUnsupported: forceLocalVoid === true,
    });

    const msg = result.success
      ? (result.providerCancelled
        ? 'Presentment cancelled with provider confirmation'
        : 'Local void applied — bank may still debit; monitor settlement')
      : (result.message || 'Presentment cancel not confirmed');
    return successResponse(res, msg, result);
  } catch (error) {
    console.error('[cancelEasebuzzDebit]', error.message);
    return errorResponse(res, error.message || 'Failed to cancel presentment', error.code === 'PRESENTMENT_DATE_REACHED' ? 409 : 400);
  }
};

/**
 * Bulk cancel pending eNACH presentments.
 * POST /payment-gateway/debits/bulk-cancel
 */
exports.bulkCancelEasebuzzDebits = async (req, res) => {
  try {
    const {
      items = [],
      repaymentIds = [],
      reason,
      forceLocalVoid,
      confirmPastPresentmentDate,
    } = req.body || {};
    const list = Array.isArray(items) && items.length
      ? items
      : (Array.isArray(repaymentIds) ? repaymentIds.map((id) => ({ repaymentId: id })) : []);
    if (!list.length) {
      return errorResponse(res, 'No presentments selected for cancel.', 400);
    }
    if (!reason || String(reason).trim().length < 5) {
      return errorResponse(res, 'A remark/reason of at least 5 characters is required for bulk cancel.', 400);
    }

    const resolved = [];
    for (const item of list) {
      let repaymentId = item?.repaymentId || item?.repayment_id || null;
      const mrn = item?.merchantRequestNumber || item?.merchant_request_number || null;
      if (!repaymentId && mrn) {
        const row = await db.select(
          TABLES.REPAYMENTS,
          'id',
          'transaction_id = ? OR easebuzz_debit_id = ? ORDER BY id DESC LIMIT 1',
          [String(mrn), String(mrn)]
        );
        repaymentId = row?.id || null;
      }
      if (repaymentId) resolved.push({ repaymentId: Number(repaymentId), reason: item?.reason });
    }
    if (!resolved.length) {
      return errorResponse(res, 'Could not resolve any repayment ids from the selection.', 400);
    }

    const mandateService = require('../../kyc/services/mandateService');
    const result = await mandateService.bulkCancelPresentments(resolved, {
      adminId: req.admin?.id || req.user?.id || null,
      reason: String(reason).trim(),
      source: 'admin_bulk',
      forceLocalVoid: forceLocalVoid === true,
      confirmPastPresentmentDate: confirmPastPresentmentDate === true,
      autoLocalVoidOnUnsupported: forceLocalVoid === true,
    });
    return successResponse(
      res,
      `Bulk cancel processed: ${result.success} cancelled/voided, ${result.failed} failed`,
      result
    );
  } catch (error) {
    console.error('[bulkCancelEasebuzzDebits]', error.message);
    return errorResponse(res, error.message || 'Bulk cancel failed', 500);
  }
};

/**
 * Execute automated eNACH auto-debit run on-demand
 */
exports.runAutoDebitNow = async (req, res) => {
  try {
    const autoDebitWorker = require('../../../workers/autoDebitWorker');
    // Ops manual "Run now" bypasses cutoff window but still respects auto_enabled / mode=manual
    const result = await autoDebitWorker.runAutoDebitPass({ forcePresent: true });
    return successResponse(res, 'Auto-debit presentment cycle executed successfully', result);
  } catch (error) {
    console.error('[runAutoDebitNow] Error:', error.message);
    return errorResponse(res, error.message || 'Auto-debit run failed', 500);
  }
};

/**
 * GET /payment-gateway/collection-settings
 */
exports.getEnachCollectionSettings = async (req, res) => {
  try {
    const enachCollectionSettingsService = require('../../kyc/services/enachCollectionSettingsService');
    const settings = await enachCollectionSettingsService.getSettings();
    return successResponse(res, 'eNACH collection settings', {
      ...settings,
      withinCutoffNow: enachCollectionSettingsService.isWithinCutoffWindow(settings),
      cancelPresentmentSupported: false,
    });
  } catch (error) {
    console.error('[getEnachCollectionSettings]', error.message);
    return errorResponse(res, error.message || 'Failed to load collection settings', 500);
  }
};

/**
 * PATCH /payment-gateway/collection-settings
 */
exports.updateEnachCollectionSettings = async (req, res) => {
  try {
    const enachCollectionSettingsService = require('../../kyc/services/enachCollectionSettingsService');
    const adminId = req.admin?.id || req.user?.id || null;
    const settings = await enachCollectionSettingsService.updateSettings(req.body || {}, adminId);
    try {
      const eventService = require('../../../services/audit/eventService');
      await eventService.recordEvent({
        eventType: 'ENACH_COLLECTION_SETTINGS_UPDATED',
        targetTable: 'tbl_enach_collection_settings',
        targetId: settings.id || 0,
        adminId,
        payload: settings,
      });
    } catch (_) {}
    return successResponse(res, 'eNACH collection settings updated', settings);
  } catch (error) {
    console.error('[updateEnachCollectionSettings]', error.message);
    return errorResponse(res, error.message || 'Failed to update collection settings', error.code ? 400 : 500);
  }
};

/**
 * GET /payment-gateway/collection-calendar
 */
exports.getEnachCollectionCalendar = async (req, res) => {
  try {
    const calendarService = require('../../kyc/services/enachCollectionCalendarService');
    const days = await calendarService.getCalendar({
      from: req.query.from,
      to: req.query.to,
    });
    return successResponse(res, 'EMI collection calendar', { days });
  } catch (error) {
    console.error('[getEnachCollectionCalendar]', error.message);
    return errorResponse(res, error.message || 'Failed to load calendar', 500);
  }
};

/**
 * GET /payment-gateway/collection-dues
 */
exports.getEnachCollectionDues = async (req, res) => {
  try {
    const calendarService = require('../../kyc/services/enachCollectionCalendarService');
    const data = await calendarService.getDues(req.query || {});
    return successResponse(res, 'EMI collection dues', data);
  } catch (error) {
    console.error('[getEnachCollectionDues]', error.message);
    return errorResponse(res, error.message || 'Failed to load dues', 500);
  }
};

/**
 * GET /payment-gateway/collection-summary
 */
exports.getEnachCollectionSummary = async (req, res) => {
  try {
    const calendarService = require('../../kyc/services/enachCollectionCalendarService');
    const summary = await calendarService.getSummaryKpis();
    return successResponse(res, 'eNACH collection summary', summary);
  } catch (error) {
    console.error('[getEnachCollectionSummary]', error.message);
    return errorResponse(res, error.message || 'Failed to load summary', 500);
  }
};

/**
 * POST /payment-gateway/collection-validate
 * Dry-run eligibility for selected repayment IDs before manual present.
 */
exports.validateEnachCollection = async (req, res) => {
  try {
    const repaymentIds = Array.isArray(req.body?.repaymentIds)
      ? req.body.repaymentIds
      : req.body?.repaymentId
        ? [req.body.repaymentId]
        : [];
    if (!repaymentIds.length) {
      return errorResponse(res, 'repaymentIds are required', 400);
    }
    const eligibilityService = require('../../kyc/services/enachEligibilityService');
    const results = await eligibilityService.evaluateMany(repaymentIds.map(Number));
    const eligible = results.filter((r) => r.eligible);
    const excluded = results.filter((r) => !r.eligible);
    const totalEligibleAmount = eligible.reduce((s, r) => s + Number(r.debitAmount || 0), 0);
    return successResponse(res, 'eNACH validation complete', {
      total: results.length,
      eligibleCount: eligible.length,
      excludedCount: excluded.length,
      totalEligibleAmount,
      expectedDebitDates: [...new Set(eligible.map((r) => r.expectedDebitDate).filter(Boolean))],
      cancelPresentmentSupported: false,
      results,
    });
  } catch (error) {
    console.error('[validateEnachCollection]', error.message);
    return errorResponse(res, error.message || 'Validation failed', 500);
  }
};

/**
 * GET /payment-gateway/collection-alerts
 */
exports.getEnachCollectionAlerts = async (req, res) => {
  try {
    const alertService = require('../../kyc/services/enachCollectionAlertService');
    const alerts = await alertService.listAlerts({
      status: req.query.status || 'open',
      limit: req.query.limit,
      offset: req.query.offset,
    });
    return successResponse(res, 'eNACH collection alerts', { alerts });
  } catch (error) {
    console.error('[getEnachCollectionAlerts]', error.message);
    return errorResponse(res, error.message || 'Failed to load alerts', 500);
  }
};

/**
 * PATCH /payment-gateway/collection-alerts/:id
 */
exports.updateEnachCollectionAlert = async (req, res) => {
  try {
    const alertService = require('../../kyc/services/enachCollectionAlertService');
    const alert = await alertService.updateAlertStatus(req.params.id, {
      status: req.body?.status,
      notes: req.body?.notes,
      ledgerAdjustmentId: req.body?.ledgerAdjustmentId,
      adminId: req.admin?.id || req.user?.id || null,
    });
    return successResponse(res, 'Alert updated', alert);
  } catch (error) {
    console.error('[updateEnachCollectionAlert]', error.message);
    return errorResponse(res, error.message || 'Failed to update alert', 400);
  }
};

const safeJsonParse = (value) => {
  if (!value) return null;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
};

const formatDateOnly = (value) => {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  const str = String(value);
  return str.length >= 10 ? str.slice(0, 10) : str;
};

const mapRazorpayDebitRow = (row) => {
  const webhook = safeJsonParse(row.webhook_payload);
  const request = safeJsonParse(row.request_payload);
  const response = safeJsonParse(row.response_payload);
  const payment = webhook?.payment?.entity || webhook?.payment || (webhook?.entity === 'payment' ? webhook : null) || response || request?.payment || null;
  const rawStatus = String(row.status || payment?.status || '').toLowerCase().trim();
  const status =
    rawStatus === 'success' || rawStatus === 'captured'
      ? 'success'
      : ['failed', 'failure', 'rejected', 'cancelled', 'canceled'].includes(rawStatus)
        ? 'failure'
        : 'in_process';
  const errorDesc =
    row.error_message ||
    payment?.error_description ||
    payment?.error_reason ||
    null;
  const errorCode = row.error_code || payment?.error_code || null;
  const bankRef =
    row.bank_ref_num ||
    payment?.acquirer_data?.bank_transaction_id ||
    payment?.acquirer_data?.rrn ||
    row.repayment_utr ||
    null;
  const presentmentDate = formatDateOnly(row.created_at);

  return {
    id: row.razorpay_payment_id || row.merchant_txnid,
    pg_transaction_id: row.razorpay_payment_id || row.razorpay_order_id || null,
    merchant_request_number: row.merchant_txnid,
    repayment_id: row.repayment_id || null,
    loan_application_id: row.loan_application_id || null,
    application_no: row.application_no || null,
    customer_name: row.customer_name || null,
    amount: Number(row.amount || 0),
    net_amount: Number(row.amount || 0),
    presentment_date: presentmentDate,
    status,
    status_at_bank: payment?.status || rawStatus || null,
    bank_reference_number: bankRef,
    transaction_reference_number: row.razorpay_order_id || null,
    umrn: row.umrn || null,
    provider: 'razorpay',
    created_at: row.created_at,
    mandate: {
      mandate_id: row.razorpay_token_id || row.nach_txn_id || null,
      transaction_id: row.application_no || row.nach_txn_id || null,
      mandate_type: 'ENACH',
      umrn: row.umrn || null,
    },
    ...(errorDesc || errorCode
      ? {
          response_meta: {
            code: errorCode || '',
            description: errorDesc || '',
          },
          failure_reason: errorDesc || undefined,
        }
      : {}),
  };
};

/**
 * Fetch list of Debit Requests (presentments).
 * Razorpay (production NACH): local tbl_payment_transactions only.
 * Easebuzz (legacy): live AutoCollect API.
 * Endpoint: GET /admin/payment-gateway/debits
 */
exports.getEasebuzzDebits = async (req, res) => {
  try {
    const {
      createdAt,
      createdAtStart,
      createdAtEnd,
      mandateId,
      mandateTransactionId,
      mandateType = 'ENACH',
      merchantRequestNumber,
      status,
      umrn,
      pageSize,
      current,
    } = req.query;

    if (String(config.nachProvider || 'razorpay').toLowerCase() === 'razorpay') {
      const limit = Math.min(Math.max(parseInt(pageSize, 10) || 25, 1), 100);
      const page = Math.max(parseInt(current, 10) || 1, 1);
      const offset = (page - 1) * limit;

      const where = [`pt.provider = 'razorpay'`, `pt.txn_type = 'auto_debit'`];
      const params = [];

      const statusFilter = String(status || '').toLowerCase().trim();
      if (statusFilter && statusFilter !== 'all') {
        if (statusFilter === 'success') {
          where.push(`pt.status IN ('success', 'captured')`);
        } else if (statusFilter === 'failure' || statusFilter === 'failed') {
          where.push(`pt.status IN ('failed', 'failure', 'rejected', 'cancelled', 'canceled')`);
        } else if (statusFilter === 'in_process' || statusFilter === 'pending') {
          where.push(`pt.status IN ('initiating', 'initiated', 'verifying', 'accepted', 'in_process', 'pending')`);
        } else {
          where.push(`pt.status = ?`);
          params.push(statusFilter);
        }
      }

      if (merchantRequestNumber) {
        const like = `%${String(merchantRequestNumber).trim()}%`;
        where.push(`(
          pt.merchant_txnid LIKE ? OR pt.razorpay_payment_id LIKE ? OR pt.razorpay_order_id LIKE ?
          OR pt.bank_ref_num LIKE ? OR m.umrn LIKE ? OR m.nach_txn_id LIKE ?
          OR la.loan_account_number LIKE ? OR la.lead_id LIKE ?
        )`);
        params.push(like, like, like, like, like, like, like, like);
      }
      if (mandateTransactionId) {
        where.push(`(m.nach_txn_id = ? OR m.mandate_request_id = ?)`);
        params.push(String(mandateTransactionId).trim(), String(mandateTransactionId).trim());
      }
      if (mandateId) {
        where.push(`(m.razorpay_token_id = ? OR m.nach_txn_id = ?)`);
        params.push(String(mandateId).trim(), String(mandateId).trim());
      }
      if (umrn) {
        where.push(`m.umrn = ?`);
        params.push(String(umrn).trim());
      }
      if (createdAt) {
        where.push(`DATE(pt.created_at) = ?`);
        params.push(String(createdAt).trim());
      }
      if (createdAtStart) {
        where.push(`DATE(pt.created_at) >= ?`);
        params.push(String(createdAtStart).trim());
      }
      if (createdAtEnd) {
        where.push(`DATE(pt.created_at) <= ?`);
        params.push(String(createdAtEnd).trim());
      }

      const rows = await db.queryAll(
        `SELECT pt.id, pt.loan_application_id, pt.repayment_id, pt.user_id, pt.merchant_txnid,
                pt.razorpay_order_id, pt.razorpay_payment_id, pt.amount, pt.status,
                pt.bank_ref_num, pt.error_code, pt.error_message,
                pt.request_payload, pt.response_payload, pt.webhook_payload, pt.created_at,
                COALESCE(la.loan_account_number, la.lead_id) AS application_no,
                up.full_name AS customer_name,
                r.utr_number AS repayment_utr,
                m.umrn, m.nach_txn_id, m.razorpay_token_id
         FROM ${TABLES.PAYMENT_TRANSACTIONS} pt
         LEFT JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = pt.loan_application_id
         LEFT JOIN ${TABLES.REPAYMENTS} r ON r.id = pt.repayment_id
         LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = pt.user_id
         LEFT JOIN ${TABLES.MANDATE_REGISTRATIONS} m
           ON m.id = (
             SELECT m2.id FROM ${TABLES.MANDATE_REGISTRATIONS} m2
             WHERE m2.loan_application_id = pt.loan_application_id
             ORDER BY m2.id DESC LIMIT 1
           )
         WHERE ${where.join(' AND ')}
         ORDER BY pt.id DESC
         LIMIT ? OFFSET ?`,
        [...params, limit + 1, offset]
      );

      const hasNext = (rows || []).length > limit;
      const pageRows = hasNext ? rows.slice(0, limit) : rows || [];
      const results = pageRows.map(mapRazorpayDebitRow);

      return successResponse(res, 'Razorpay debit requests fetched successfully', {
        provider: 'razorpay',
        results,
        pagination: {
          hasNext,
          showing: {
            from: results.length ? offset + 1 : 0,
            to: offset + results.length,
          },
        },
      });
    }

    const easebuzzAutoCollectService = require('../../../services/payment/easebuzzAutoCollectService');
    const data = await easebuzzAutoCollectService.listDebits({
      createdAt,
      createdAtStart,
      createdAtEnd,
      mandateId,
      mandateTransactionId,
      mandateType,
      merchantRequestNumber,
      status,
      umrn,
      pageSize,
      current,
    });

    return successResponse(res, 'Debit requests fetched successfully', data);
  } catch (error) {
    console.error('[getEasebuzzDebits] Error:', error.razorpay || error.response?.data || error.message);
    const msg = error.response?.data?.message || error.message || 'Failed to fetch debit requests';
    return errorResponse(res, msg, error.response?.status || error.statusCode || 500);
  }
};

/**
 * Retrieve single debit request details
 * Endpoint: GET /admin/payment-gateway/debits/:idOrMrn
 */
exports.getEasebuzzDebitDetails = async (req, res) => {
  try {
    const { idOrMrn } = req.params;
    if (String(config.nachProvider || 'razorpay').toLowerCase() === 'razorpay') {
      const id = String(idOrMrn || '').trim();
      const row = await db.query(
        `SELECT pt.id, pt.loan_application_id, pt.repayment_id, pt.user_id, pt.merchant_txnid,
                pt.razorpay_order_id, pt.razorpay_payment_id, pt.amount, pt.status,
                pt.bank_ref_num, pt.error_code, pt.error_message,
                pt.request_payload, pt.response_payload, pt.webhook_payload, pt.created_at,
                COALESCE(la.loan_account_number, la.lead_id) AS application_no,
                up.full_name AS customer_name,
                r.utr_number AS repayment_utr,
                m.umrn, m.nach_txn_id, m.razorpay_token_id
         FROM ${TABLES.PAYMENT_TRANSACTIONS} pt
         LEFT JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = pt.loan_application_id
         LEFT JOIN ${TABLES.REPAYMENTS} r ON r.id = pt.repayment_id
         LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = pt.user_id
         LEFT JOIN ${TABLES.MANDATE_REGISTRATIONS} m
           ON m.id = (
             SELECT m2.id FROM ${TABLES.MANDATE_REGISTRATIONS} m2
             WHERE m2.loan_application_id = pt.loan_application_id
             ORDER BY m2.id DESC LIMIT 1
           )
         WHERE pt.provider = 'razorpay'
           AND (pt.merchant_txnid = ? OR pt.razorpay_payment_id = ? OR pt.razorpay_order_id = ?)
         ORDER BY pt.id DESC LIMIT 1`,
        [id, id, id]
      );
      if (!row) {
        return errorResponse(res, 'Debit request not found.', 404);
      }
      const mapped = mapRazorpayDebitRow(row);
      if (row.razorpay_payment_id) {
        try {
          const razorpayMandateService = require('../../../services/payment/razorpayMandateService');
          const livePayment = await razorpayMandateService.fetchPayment(row.razorpay_payment_id);
          mapped.status_at_bank = livePayment?.status || mapped.status_at_bank;
          if (livePayment?.status === 'captured') mapped.status = 'success';
          else if (['failed', 'cancelled', 'canceled'].includes(String(livePayment?.status || '').toLowerCase())) {
            mapped.status = 'failure';
          }
          mapped.bank_reference_number =
            livePayment?.acquirer_data?.bank_transaction_id ||
            livePayment?.acquirer_data?.rrn ||
            mapped.bank_reference_number;
        } catch (liveErr) {
          console.warn('[getEasebuzzDebitDetails] Razorpay live lookup skipped:', liveErr.message);
        }
      }
      return successResponse(res, 'Debit request details fetched', { data: mapped });
    }

    const easebuzzAutoCollectService = require('../../../services/payment/easebuzzAutoCollectService');
    const data = await easebuzzAutoCollectService.retrieveDebit(idOrMrn);
    return successResponse(res, 'Debit request details fetched', data);
  } catch (error) {
    console.error('[getEasebuzzDebitDetails] Error:', error.razorpay || error.response?.data || error.message);
    const msg = error.response?.data?.message || error.message || 'Failed to retrieve debit details';
    return errorResponse(res, msg, error.response?.status || error.statusCode || 500);
  }
};

/**
 * Create Scheduler (eNACH / UPI / SI)
 * Endpoint: POST /autocollect/v1/scheduler
 */
exports.createEasebuzzScheduler = async (req, res) => {
  try {
    const { merchantRequestNumber, schedules } = req.body;
    const mrn = (merchantRequestNumber || `SCH_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`).slice(0, 40);

    const easebuzzAutoCollectService = require('../../../services/payment/easebuzzAutoCollectService');
    const result = await easebuzzAutoCollectService.createScheduler({
      merchantRequestNumber: mrn,
      schedules,
    });

    return successResponse(res, 'Scheduler created successfully', result);
  } catch (error) {
    console.error('[createEasebuzzScheduler] Error:', error.response?.data || error.message);
    const msg = error.response?.data?.message || error.message || 'Failed to create scheduler';
    return errorResponse(res, msg, error.response?.status || 500);
  }
};

/**
 * Update Scheduler Status (pause / resume / cancel)
 * Endpoint: POST /autocollect/v1/scheduler/{scheduler_id}/status_update/
 */
exports.updateEasebuzzSchedulerStatus = async (req, res) => {
  try {
    const { schedulerId } = req.params;
    const { status } = req.body;

    const easebuzzAutoCollectService = require('../../../services/payment/easebuzzAutoCollectService');
    const result = await easebuzzAutoCollectService.updateSchedulerStatus({
      schedulerId,
      status,
    });

    return successResponse(res, result.message || 'Scheduler status updated', result);
  } catch (error) {
    console.error('[updateEasebuzzSchedulerStatus] Error:', error.response?.data || error.message);
    const msg = error.response?.data?.message || error.message || 'Failed to update scheduler status';
    return errorResponse(res, msg, error.response?.status || 500);
  }
};

/**
 * Edit Scheduler Amount and Debits
 * Endpoint: POST /autocollect/v1/scheduler/{scheduler_id}/update/
 */
exports.editEasebuzzScheduler = async (req, res) => {
  try {
    const { schedulerId } = req.params;
    const { debitAmount, numberOfDebits } = req.body;

    const easebuzzAutoCollectService = require('../../../services/payment/easebuzzAutoCollectService');
    const result = await easebuzzAutoCollectService.editScheduler({
      schedulerId,
      debitAmount,
      numberOfDebits,
    });

    return successResponse(res, 'Scheduler updated successfully', result);
  } catch (error) {
    console.error('[editEasebuzzScheduler] Error:', error.response?.data || error.message);
    const msg = error.response?.data?.message || error.message || 'Failed to edit scheduler';
    return errorResponse(res, msg, error.response?.status || 500);
  }
};

/**
 * Download / View Scheduler Report
 * Endpoint: GET /autocollect/v1/scheduler/{scheduler_id}/report_download/
 */
exports.getEasebuzzSchedulerReport = async (req, res) => {
  try {
    const { schedulerId } = req.params;
    const easebuzzAutoCollectService = require('../../../services/payment/easebuzzAutoCollectService');
    const result = await easebuzzAutoCollectService.downloadSchedulerReport(schedulerId);
    return successResponse(res, 'Scheduler report downloaded', result);
  } catch (error) {
    console.error('[getEasebuzzSchedulerReport] Error:', error.response?.data || error.message);
    const msg = error.response?.data?.message || error.message || 'Failed to download scheduler report';
    return errorResponse(res, msg, error.response?.status || 500);
  }
};

exports.getAllUsersWithProgress = async (req, res) => {
  try {
    const result = await userService.getAllUsersWithProgress(req.query);
    return successResponse(res, 'Users with progress fetched', result);
  } catch (error) {
    return serverError(res, error);
  }
};

exports.getUserCompleteDetails = async (req, res) => {
  try {
    const { userId } = req.params;
    const result = await userService.getUserCompleteDetails(userId);
    return successResponse(res, 'User complete details fetched', result);
  } catch (error) {
    if (error.message.includes('not found')) {
      return errorResponse(res, error.message, 404);
    }
    return serverError(res, error);
  }
};

exports.uploadSalarySlip = async (req, res) => {
  try {
    const { applicationId } = req.params;
    const { userId, monthTag } = req.body;
    const fileUrl = req.file ? req.file.path : req.body.fileUrl;
    const fileFormat = req.file ? req.file.mimetype : req.body.fileFormat || null;
    const adminId = req.user.id;

    if (!fileUrl) {
      return errorResponse(res, 'Upload failed: no file received. Please choose a PDF or image and try again.', 400);
    }

    const result = await documentService.uploadSalarySlip(userId, applicationId, fileUrl, monthTag, fileFormat, adminId);
    return successResponse(res, 'Salary slip uploaded successfully', result);
  } catch (error) {
    if (error.message?.includes('terminal state')) {
      return errorResponse(res, error.message, 400);
    }
    console.error('[uploadSalarySlip]', error.message || error);
    return errorResponse(res, error.message || 'Could not upload salary slip. Please try again.', 500);
  }
};

exports.deleteSalarySlip = async (req, res) => {
  try {
    const result = await documentService.deleteSalarySlip(
      req.params.applicationId,
      req.params.slipId,
      req.user.id,
      req.ip
    );
    return successResponse(res, 'Employment proof deleted', result);
  } catch (error) {
    if (error.statusCode) {
      return errorResponse(res, error.message, error.statusCode);
    }
    console.error('[deleteSalarySlip]', error.message || error);
    return serverError(res, error);
  }
};

exports.uploadEsignDocument = async (req, res) => {
  try {
    const { applicationId } = req.params;
    const adminId = req.user.id;
    console.log('[AdminController] uploadEsignDocument Called');

    const admin = await db.query(
      'SELECT r.role_name, r.role_code FROM tbl_admins a JOIN tbl_roles r ON a.role_id = r.id WHERE a.id = ?',
      [adminId]
    );
    const roleCode = admin?.role_code;
    const allowedRoles = ['super_admin', 'org_admin', 'operations', 'operations_manager', 'admin', 'credit_manager'];
    if (!allowedRoles.includes(roleCode)) {
      return errorResponse(res, `Permission denied: Only Operations or Credit Manager can upload e-sign documents. You are: ${admin?.role_name || roleCode}`, 403);
    }

    // CRITICAL FIX: Multer processes FormData. req.body.docType is reliable if validated.
    // req.query.docType might be polluted or empty string if forwarded incorrectly.
    let docType = req.body.docType || req.query.docType;

    console.log(`[AdminController] Resolved docType: "${docType}"`);

    // Map 'agreement' to 'loan_agreement' if necessary
    if (docType === 'agreement') docType = 'loan_agreement';

    // STRICT VALIDATION
    const validTypes = ['loan_agreement', 'sanction_letter'];
    if (!docType || !validTypes.includes(docType)) {
      console.error(`[AdminController] Invalid docType: ${docType}`);
      return errorResponse(res, 'Invalid Document Type. Must be loan_agreement or sanction_letter', 400);
    }

    const fileUrl = req.file ? req.file.path : req.body.fileUrl;
    const fileFormat = req.file ? req.file.mimetype : 'application/pdf';
    console.log('[AdminController] File URL:', fileUrl);

    const result = await documentService.uploadEsignDocument(
      applicationId,
      docType,
      fileUrl,
      fileFormat,
      adminId,
      getClientIpAddress(req)
    );
    return successResponse(res, 'E-Sign document uploaded successfully', result);
  } catch (error) {
    console.error('[AdminController] Error:', error);
    const msg = error.message || '';
    if (
      msg.includes('not found') ||
      msg.includes('permission') ||
      msg.includes('Video') ||
      msg.includes('cannot be completed') ||
      msg.includes('Cannot complete') ||
      msg.includes('terminal state') ||
      msg.includes('already completed')
    ) {
      return errorResponse(res, msg, 400);
    }
    return serverError(res, error);
  }
};

exports.uploadBankStatement = async (req, res) => {
  try {
    const { applicationId } = req.params;
    const { userId, statementPassword, pdfPassword } = req.body;
    const fileUrl = req.file ? req.file.path : req.body.fileUrl;
    const fileFormat = req.file ? req.file.mimetype : 'application/pdf';

    if (!fileUrl) {
      return errorResponse(res, 'Upload failed: no PDF received. Please choose a bank statement PDF and try again.', 400);
    }

    const password = statementPassword || pdfPassword || null;
    const result = await documentService.uploadBankStatement(userId, applicationId, fileUrl, fileFormat, password);
    return successResponse(res, 'Bank statement uploaded successfully', result);
  } catch (error) {
    if (error.message?.includes('terminal state')) {
      return errorResponse(res, error.message, 400);
    }
    console.error('[uploadBankStatement]', error.message || error);
    return errorResponse(res, error.message || 'Could not upload bank statement. Please try again.', 500);
  }
};

exports.updateBankStatementPassword = async (req, res) => {
  try {
    const { applicationId, statementId } = req.params;
    const role = String(req.user?.role_code || req.user?.role || '').toLowerCase();
    if (!['credit_manager', 'admin', 'super_admin', 'org_admin', 'underwriter'].includes(role)) {
      return errorResponse(res, 'Unauthorized action', 403);
    }
    await assertStaffAppAccess(req, applicationId);
    const password = req.body?.statementPassword ?? req.body?.pdfPassword ?? req.body?.password ?? '';
    const result = await documentService.updateBankStatementPassword(
      applicationId,
      statementId,
      password
    );
    return successResponse(res, 'Bank statement password updated', result);
  } catch (error) {
    return errorResponse(res, error.message || 'Failed to update password', 400);
  }
};

exports.getSanctionLetter = async (req, res) => {
  try {
    const { applicationId } = req.params;
    await assertStaffAppAccess(req, applicationId);

    // 1. Check if a signed sanction letter exists in esign docs
    const esignDoc = await db.query(
      `SELECT signed_document_url FROM ${TABLES.ESIGN_DOCUMENTS}
       WHERE loan_application_id = ?
         AND document_type IN ('sanction_letter', 'combined_agreement')
         AND esign_status IN ('signed', 'completed', 'success')
         AND signed_document_url IS NOT NULL AND signed_document_url != ''
       ORDER BY id DESC LIMIT 1`,
      [applicationId]
    );
    const esignRow = Array.isArray(esignDoc) ? esignDoc[0] : esignDoc;

    if (esignRow && esignRow.signed_document_url) {
      const url = esignRow.signed_document_url;
      console.log(`[AdminController] Serving signed Sanction Letter from: ${url}`);

      const application = await db.select(TABLES.LOAN_APPLICATIONS, 'lead_id, loan_account_number', 'id = ?', [applicationId]);
      const appNumber = publicLoanRef(application) || applicationId;
      const filename = `Sanction_Letter_${appNumber}.pdf`;

      if (s3Service.isS3Url(url)) {
        const key = s3Service.extractKeyFromUrl(url);
        const s3Object = await s3Service.getObjectStream(key);
        res.set({
          'Content-Type': 'application/pdf',
          'Content-Disposition': `inline; filename="${filename}"`,
          'Cache-Control': 'no-cache'
        });
        if (s3Object.contentLength) {
          res.setHeader('Content-Length', s3Object.contentLength);
        }
        return s3Object.stream.pipe(res);
      }

      const accessibleUrl = s3Service.resolveAccessibleUrl(url, { category: 'esign-documents' }) || url;
      const response = await axios.get(accessibleUrl, {
        responseType: 'arraybuffer',
        timeout: 30000,
        headers: { 'Accept': '*/*' }
      });

      if (!response.data || response.data.length === 0) {
        return errorResponse(res, 'Document is empty or unavailable', 404);
      }

      res.set({
        'Content-Type': 'application/pdf',
        'Content-Length': response.data.length,
        'Content-Disposition': `inline; filename="${filename}"`,
        'Cache-Control': 'no-cache'
      });

      return res.send(Buffer.from(response.data));
    }

    // 2. No signed version — check if application status allows generation
    const application = await db.select(TABLES.LOAN_APPLICATIONS, 'application_status', 'id = ?', [applicationId]);
    if (!application) {
      return errorResponse(res, 'Application not found', 404);
    }

    const allowedStatuses = [
      'offer_accepted',
      'video_declaration_pending', 'video_declaration_submitted', 'video_declaration_rejected',
      'esign_pending', 'esign_completed', 'mandate_pending', 'payment_pending',
      'disbursed', 'closed'
    ];

    if (application.application_status === 'offer_sent') {
      return errorResponse(res, 'Customer has not accepted the sanction letter yet. Waiting for customer acceptance.', 400);
    }

    if (!allowedStatuses.includes(application.application_status)) {
      return errorResponse(res, 'Sanction letter is not available yet. Offer must be sent first.', 400);
    }

    // 3. Fall back to generating
    console.log(`[AdminController] No signed Sanction Letter found for appId ${applicationId}. Generating...`);
    return documentController.generateSanctionLetter(req, res);

  } catch (error) {
    console.error('[AdminController] Sanction Letter Error:', error.message);
    return serverError(res, error);
  }
};

exports.getCAM = async (req, res) => {
  try {
    await assertStaffAppAccess(req, req.params.applicationId);
  } catch (error) {
    return sendServiceError(res, error);
  }
  return documentController.generateCAM(req, res);
};

exports.getLoanAgreement = async (req, res) => {
  try {
    const { applicationId } = req.params;
    await assertStaffAppAccess(req, applicationId);

    const variant = String(req.query.variant || '').toLowerCase();
    if (variant === 'unsigned') {
      const esignService = require('../../kyc/services/esignService');
      const { pdfBuffer, loanRef } = await esignService.buildCombinedLoanAgreementPdf(applicationId);
      const filename = `Loan_Agreement_${loanRef || applicationId}.pdf`;
      res.set({
        'Content-Type': 'application/pdf',
        'Content-Length': pdfBuffer.length,
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'no-cache'
      });
      return res.send(pdfBuffer);
    }

    // Check if loan has signed agreement
    const esignDoc = await db.query(
      `SELECT signed_document_url FROM ${TABLES.ESIGN_DOCUMENTS}
       WHERE loan_application_id = ?
         AND document_type IN ('loan_agreement', 'combined_agreement')
         AND esign_status IN ('signed', 'completed', 'success')
         AND signed_document_url IS NOT NULL AND signed_document_url != ''
       ORDER BY id DESC LIMIT 1`,
      [applicationId]
    );
    const esignRow = Array.isArray(esignDoc) ? esignDoc[0] : esignDoc;

    if (!esignRow || !esignRow.signed_document_url) {
      console.log(`[AdminController] No signed Loan Agreement found for appId ${applicationId}. Falling back to generation.`);
      return documentController.generateLoanAgreement(req, res);
    }

    const url = esignRow.signed_document_url;
    console.log(`[AdminController] Serving Loan Agreement from: ${url}`);

    const application = await db.select(TABLES.LOAN_APPLICATIONS, 'lead_id, loan_account_number', 'id = ?', [applicationId]);
    const appNumber = publicLoanRef(application) || applicationId;
    const filename = `Loan_Agreement_${appNumber}.pdf`;

    if (s3Service.isS3Url(url)) {
      const key = s3Service.extractKeyFromUrl(url);
      const s3Object = await s3Service.getObjectStream(key);
      res.set({
        'Content-Type': 'application/pdf',
        'Content-Disposition': `inline; filename="${filename}"`,
        'Cache-Control': 'no-cache'
      });
      if (s3Object.contentLength) {
        res.setHeader('Content-Length', s3Object.contentLength);
      }
      return s3Object.stream.pipe(res);
    }

    const accessibleUrl = s3Service.resolveAccessibleUrl(url, { category: 'esign-documents' }) || url;
    const response = await axios.get(accessibleUrl, {
      responseType: 'arraybuffer',
      timeout: 30000,
      headers: { 'Accept': '*/*' }
    });

    if (!response.data || response.data.length === 0) {
      return errorResponse(res, 'Document is empty or unavailable', 404);
    }

    res.set({
      'Content-Type': 'application/pdf',
      'Content-Length': response.data.length,
      'Content-Disposition': `inline; filename="${filename}"`,
      'Cache-Control': 'no-cache'
    });

    return res.send(Buffer.from(response.data));

  } catch (error) {
    console.error('[AdminController] Loan Agreement Proxy Error:', error.message);
    return serverError(res, error);
  }
};

// ==========================================
// BLOCKED LOCATIONS MANAGEMENT
// ==========================================
exports.getBlockedLocations = async (req, res) => {
  try {
    const result = await settingsService.getBlockedLocations();
    return successResponse(res, 'Blocked locations fetched', result);
  } catch (error) {
    return serverError(res, error);
  }
};

exports.addBlockedLocation = async (req, res) => {
  try {
    const { block_type, value, reason } = req.body;
    const adminId = req.user.id;

    if (!block_type || !value) {
      return errorResponse(res, 'block_type and value are required', 400);
    }
    if (!['state', 'pincode'].includes(block_type)) {
      return errorResponse(res, 'block_type must be "state" or "pincode"', 400);
    }

    const result = await settingsService.addBlockedLocation(block_type, value, reason, adminId);

    // Clear cache to reflect new blocked location immediately
    await clearCache(adminId);

    return createdResponse(res, 'Location blocked successfully', result);
  } catch (error) {
    if (error.message.includes('already blocked')) {
      return errorResponse(res, error.message, 400);
    }
    return serverError(res, error);
  }
};

exports.removeBlockedLocation = async (req, res) => {
  try {
    const { id } = req.params;
    const result = await settingsService.removeBlockedLocation(id);

    // Clear cache to reflect removal immediately
    await clearCache(req.user.id);

    return successResponse(res, 'Location unblocked successfully', result);
  } catch (error) {
    if (error.message.includes('not found')) {
      return errorResponse(res, error.message, 404);
    }
    return serverError(res, error);
  }
};

// ==========================================
// OFFICE EMAIL VERIFICATION
// ==========================================

exports.sendOfficeEmailOTP = async (req, res) => {
  try {
    const { userId } = req.params;
    const { officeEmail } = req.body;

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    const trimmed = String(officeEmail || '').trim();
    if (!trimmed || !emailRegex.test(trimmed)) {
      return errorResponse(res, 'Please provide a valid office email address (e.g. name@company.com)', 400);
    }

    const result = await userService.sendOfficeEmailOTP(userId, trimmed);
    return successResponse(res, result.message || 'OTP sent to office email', result);
  } catch (error) {
    if (error.message && /valid office email|required/i.test(error.message)) {
      return errorResponse(res, error.message, 400);
    }
    return errorResponse(res, error.message || 'Failed to send office verification email', 400);
  }
};

exports.verifyOfficeEmailOTP = async (req, res) => {
  try {
    const { userId } = req.params;
    const { otp, officeEmail } = req.body;

    if (!otp) {
      return errorResponse(res, 'OTP is required', 400);
    }

    const result = await userService.verifyOfficeEmailOTP(userId, otp, officeEmail);
    await clearCache(userId);
    return successResponse(res, result.message || 'Office email verified successfully', result);
  } catch (error) {
    if (
      error.message &&
      (error.message.includes('Invalid') ||
        error.message.includes('expired') ||
        error.message.includes('valid office email') ||
        error.message.includes('6-digit'))
    ) {
      return errorResponse(res, error.message, 400);
    }
    return serverError(res, error);
  }
};

exports.verifyOfficeEmailViaAPI = async (req, res) => {
  try {
    const { userId } = req.params;
    const { officeEmail } = req.body;

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    const trimmed = String(officeEmail || '').trim();
    if (!trimmed || !emailRegex.test(trimmed)) {
      return errorResponse(res, 'Please provide a valid office email address (e.g. name@company.com)', 400);
    }

    const result = await userService.verifyOfficeEmailViaAPI(userId, trimmed);
    await clearCache(userId);
    return successResponse(res, result.message || 'Office email verified successfully', result);
  } catch (error) {
    return errorResponse(res, error.message || 'Failed to verify office email via API', 400);
  }
};


// ==========================================
// DOCUMENT REMARKS / OTHER DOCS / REFS / PROFILE
// ==========================================

const documentExtras = require('../services/applications/applicationDocumentExtrasService');

function extrasError(res, error) {
  const status = error.statusCode || (error.message?.includes('not found') ? 404 : 500);
  if (status >= 500) console.error('[documentExtras]', error);
  return errorResponse(res, error.message || 'Request failed', status >= 500 ? 500 : status);
}

exports.listDocumentRemarks = async (req, res) => {
  try {
    const data = await documentExtras.listDocumentRemarks(req.params.applicationId);
    return successResponse(res, 'Document remarks loaded', data);
  } catch (error) {
    return extrasError(res, error);
  }
};

exports.upsertDocumentRemark = async (req, res) => {
  try {
    const result = await documentExtras.upsertDocumentRemark({
      applicationRef: req.params.applicationId,
      documentCategory: req.body.documentCategory,
      documentId: req.body.documentId,
      remark: req.body.remark,
      remarkId: req.body.remarkId || null,
      adminId: req.user?.id || null,
    });
    return successResponse(res, 'Remark saved', result);
  } catch (error) {
    return extrasError(res, error);
  }
};

exports.deleteDocumentRemark = async (req, res) => {
  try {
    const result = await documentExtras.deleteDocumentRemark(req.params.applicationId, req.params.remarkId);
    return successResponse(res, 'Remark deleted', result);
  } catch (error) {
    return extrasError(res, error);
  }
};

exports.uploadOtherDocument = async (req, res) => {
  try {
    const fileUrl = req.file ? req.file.path : req.body.fileUrl;
    if (!fileUrl) {
      return errorResponse(res, 'Upload failed: no file received.', 400);
    }
    const result = await documentExtras.uploadOtherDocument({
      applicationRef: req.params.applicationId,
      fileUrl,
      fileFormat: req.file?.mimetype || req.body.fileFormat || null,
      documentLabel: req.body.documentLabel || req.body.label || 'Other document',
      adminId: req.user?.id || null,
    });
    return successResponse(res, 'Other document uploaded', result);
  } catch (error) {
    return extrasError(res, error);
  }
};

exports.deleteOtherDocument = async (req, res) => {
  try {
    const result = await documentExtras.deleteOtherDocument(req.params.applicationId, req.params.documentId);
    return successResponse(res, 'Other document deleted', result);
  } catch (error) {
    return extrasError(res, error);
  }
};

exports.renameOtherDocument = async (req, res) => {
  try {
    const result = await documentExtras.renameOtherDocument(
      req.params.applicationId,
      req.params.documentId,
      req.body?.documentLabel ?? req.body?.document_label ?? req.body?.label
    );
    const applicationId = req.params.applicationId;
    const adminId = req.user?.id;
    setImmediate(() => {
      clearApplicationDetailCache(applicationId);
      if (adminId) clearCache(adminId, { shared: false }).catch(() => {});
    });
    return successResponse(res, 'Other document renamed', result);
  } catch (error) {
    return extrasError(res, error);
  }
};

exports.uploadResidenceProofAdmin = async (req, res) => {
  try {
    const fileUrl = req.file ? req.file.path : req.body.fileUrl;
    if (!fileUrl) {
      return errorResponse(res, 'Upload failed: no file received.', 400);
    }
    const result = await documentExtras.uploadResidenceProofAdmin({
      applicationRef: req.params.applicationId,
      fileUrl,
      fileFormat: req.file?.mimetype || req.body.fileFormat || null,
      documentType: req.body.documentType || 'other',
    });
    return successResponse(res, 'Address proof uploaded', result);
  } catch (error) {
    return extrasError(res, error);
  }
};

exports.addApplicationReference = async (req, res) => {
  try {
    const result = await documentExtras.addApplicationReference(
      req.params.applicationId,
      req.body || {},
      req.user?.role_code || req.user?.role
    );
    return successResponse(res, 'Reference added', result);
  } catch (error) {
    return extrasError(res, error);
  }
};

exports.updateApplicationReference = async (req, res) => {
  try {
    const result = await documentExtras.updateApplicationReference(
      req.params.applicationId,
      req.params.referenceId,
      req.body || {},
      req.user?.role_code || req.user?.role
    );
    return successResponse(res, 'Reference updated', result);
  } catch (error) {
    return extrasError(res, error);
  }
};

exports.deleteApplicationReference = async (req, res) => {
  try {
    const result = await documentExtras.deleteApplicationReference(
      req.params.applicationId,
      req.params.referenceId,
      req.user?.role_code || req.user?.role
    );
    return successResponse(res, 'Reference deleted', result);
  } catch (error) {
    return extrasError(res, error);
  }
};

exports.lookupReferenceMobileName = async (req, res) => {
  try {
    const result = await documentExtras.lookupReferenceMobileName(
      req.params.applicationId,
      req.params.referenceId
    );
    return successResponse(
      res,
      result.found ? 'Linked name found' : result.name_lookup_message || 'No linked name found',
      result
    );
  } catch (error) {
    return extrasError(res, error);
  }
};

exports.updateApplicantProfileFields = async (req, res) => {
  try {
    const result = await documentExtras.updateApplicantProfile(req.params.applicationId, req.body || {});
    return successResponse(res, 'Applicant profile updated', result);
  } catch (error) {
    return extrasError(res, error);
  }
};

exports.updatePrimaryMobile = async (req, res) => {
  try {
    const mobile = req.body?.mobile ?? req.body?.primary_mobile;
    const result = await documentExtras.updatePrimaryMobile(req.params.applicationId, mobile, {
      adminId: req.user?.id,
      ipAddress: req.ip,
    });
    return successResponse(res, 'Primary mobile updated', result);
  } catch (error) {
    return extrasError(res, error);
  }
};
