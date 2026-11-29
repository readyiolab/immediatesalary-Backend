const {
  applicationCache,
  assignmentService,
  settingsService,
  callLogService,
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
  telecallerReportService,
  underwriterAllocationService,
  underwriterReportService,
  opsAllocationService,
  opsReportService,
  managementFunnelService,
  hideCustomerMobile,
  canDownloadMis,
  canFillApplication,
  maskCustomerMobileFields,
  staffRole,
  resolveApplicationRef,
  sendServiceError,
  assertStaffAppAccess
} = require('./adminControllerShared');
const { canViewCreditReports, canViewOpsReports } = require('../../../utils/identity/staffPii');
const { parseReportQuery, listStaffByRole } = require('../services/allocation/allocationHelper');
const stageEventService = require('../../loan/services/journey/stageEventService');

// ==========================================
// BLACKLISTED CUSTOMERS MANAGEMENT
// ==========================================

exports.getBlacklistedCustomers = async (req, res) => {
  try {
    const result = await settingsService.getBlacklistedCustomers(req.query);
    return successResponse(res, 'Blacklisted customers fetched', result);
  } catch (error) {
    return serverError(res, error);
  }
};

exports.getBlacklistUserSuggestions = async (req, res) => {
  try {
    const limit = req.query.limit || 15;
    const suggestions = await settingsService.getBlacklistUserSuggestions(limit);
    return successResponse(res, 'Blacklist user suggestions fetched', { suggestions });
  } catch (error) {
    return serverError(res, error);
  }
};

exports.addBlacklistedCustomer = async (req, res) => {
  try {
    const adminId = req.user.id;
    const result = await settingsService.addBlacklistedCustomer(req.body, adminId);
    await clearCache(adminId);
    return createdResponse(res, 'Customer blacklisted successfully', result);
  } catch (error) {
    if (error.message.includes('already blacklisted') || error.message.includes('required')) {
      return errorResponse(res, error.message, 400);
    }
    return serverError(res, error);
  }
};

exports.removeBlacklistedCustomer = async (req, res) => {
  try {
    const { id } = req.params;
    const adminId = req.user.id;
    const result = await settingsService.removeBlacklistedCustomer(id, adminId);
    await clearCache(adminId);
    return successResponse(res, 'Customer removed from blacklist', result);
  } catch (error) {
    if (error.message.includes('not found')) {
      return errorResponse(res, error.message, 404);
    }
    return serverError(res, error);
  }
};

exports.blacklistFromApplication = async (req, res) => {
  try {
    const { applicationId } = req.params;
    const { reason } = req.body;
    const adminId = req.user.id;

    if (!reason) {
      return errorResponse(res, 'Reason is required to blacklist a customer', 400);
    }

    const result = await settingsService.blacklistFromApplication(applicationId, reason, adminId);
    await clearCache(adminId);
    return createdResponse(res, 'Customer blacklisted and application rejected', result);
  } catch (error) {
    if (error.message.includes('already blacklisted') || error.message.includes('not found') || error.message.includes('Cannot blacklist')) {
      return errorResponse(res, error.message, 400);
    }
    return serverError(res, error);
  }
};

/** Portfolio review: Income-Bureau eligibility exceptions */
exports.listEligibilityExceptions = async (req, res) => {
  try {
    const { listExceptions } = require('../../credit-decision/services/loanEligibilityEngine');
    const data = await listExceptions({
      from: req.query.from || null,
      to: req.query.to || null,
      page: parseInt(req.query.page, 10) || 1,
      limit: parseInt(req.query.limit, 10) || 20,
    });
    return successResponse(res, 'Eligibility exceptions fetched', data);
  } catch (error) {
    return serverError(res, error);
  }
};

exports.lookupCustomerHistory = async (req, res) => {
  try {
    const query = req.query.q || req.params.customerCode;
    if (!query) {
      return errorResponse(res, 'Customer ID or PAN is required', 400);
    }
    const data = await customerHistoryService.lookupCustomerHistory(query, req.user);
    return successResponse(res, 'Customer history fetched', data);
  } catch (error) {
    return sendServiceError(res, error);
  }
};

exports.lookupExistingCustomer = async (req, res) => {
  try {
    const mobile = String(req.query.mobile || '').replace(/\D/g, '').slice(-10);
    const pancard = String(req.query.pancard || '').trim();
    if (!mobile && !pancard) {
      return errorResponse(res, 'mobile or pancard is required', 400);
    }
    const data = await customerHistoryService.lookupExistingCustomer({
      mobile: mobile || null,
      pancard: pancard || null,
    });
    return successResponse(res, data ? 'Existing customer found' : 'No existing customer', data);
  } catch (error) {
    return sendServiceError(res, error);
  }
};

function assertAssignRole(user) {
  const role = staffRole(user);
  if (role !== 'super_admin' && role !== 'org_admin' && role !== 'admin' && role !== 'underwriter') {
    const err = new Error('Only Super Admin, Admin, or Underwriter can assign leads');
    err.statusCode = 403;
    throw err;
  }
}

function assertReportAccess(user) {
  if (!canViewOpsReports(user) && !canViewCreditReports(user)) {
    const err = new Error('Reports are restricted to Super Admin');
    err.statusCode = 403;
    throw err;
  }
}

exports.getCreditManagerReport = async (req, res) => {
  try {
    assertReportAccess(req.user);
    const data = await creditManagerReportService.getCreditManagerPerformance(parseReportQuery(req.query));
    return successResponse(res, 'Credit manager report fetched', data);
  } catch (error) {
    return sendServiceError(res, error);
  }
};

exports.getUnassignedCreditLeads = async (req, res) => {
  try {
    assertReportAccess(req.user);
    const pageResult = await creditAllocationService.listUnassignedCreditLeads(parseReportQuery(req.query));
    const managers = await listStaffByRole('credit_manager');
    const telecallers = await listStaffByRole('telecaller');
    return successResponse(res, 'Unassigned credit leads fetched', { ...pageResult, managers, telecallers });
  } catch (error) {
    return sendServiceError(res, error);
  }
};

exports.assignCreditManager = async (req, res) => {
  try {
    assertAssignRole(req.user);
    const { id } = req.params;
    const { adminId } = req.body || {};
    if (!adminId) {
      return errorResponse(res, 'adminId is required', 400);
    }
    const applicationId = await resolveApplicationRef(id);
    const result = await creditAllocationService.assignCreditManager(applicationId, adminId, req.user.id);
    applicationCache.clearApplicationDetailCache(applicationId);
    await clearCache(req.user.id, { shared: false });
    await clearCache(adminId, { shared: false });
    return successResponse(res, 'Credit Manager assigned', result);
  } catch (error) {
    return sendServiceError(res, error);
  }
};

exports.assignCreditManagersBatch = async (req, res) => {
  try {
    assertAssignRole(req.user);
    const { applicationIds, adminId } = req.body || {};
    if (!adminId || !Array.isArray(applicationIds) || !applicationIds.length) {
      return errorResponse(res, 'adminId and applicationIds are required', 400);
    }
    const result = await creditAllocationService.assignCreditManagersBatch(applicationIds, adminId, req.user.id);
    await clearCache(req.user.id, { shared: false });
    await clearCache(adminId, { shared: false });
    return successResponse(res, 'Credit Managers assigned', result);
  } catch (error) {
    return sendServiceError(res, error);
  }
};

exports.autoAssignCreditManagers = async (req, res) => {
  try {
    assertAssignRole(req.user);
    const result = await creditAllocationService.autoAssignCreditManagers(req.user.id);
    await clearCache(req.user.id, { shared: false });
    return successResponse(res, 'Credit Manager auto-assignment complete', result);
  } catch (error) {
    return sendServiceError(res, error);
  }
};

function assertSuperAdmin(user) {
  const role = staffRole(user);
  if (role !== 'super_admin' && role !== 'org_admin') {
    const err = new Error('Only Super Admin can manage credit buckets');
    err.statusCode = 403;
    throw err;
  }
}

exports.getCreditBuckets = async (req, res) => {
  try {
    assertSuperAdmin(req.user);
    const creditBucketAdminService = require('../services/allocation/creditBucketAdminService');
    const managers = await creditBucketAdminService.listCreditManagerBuckets();
    return successResponse(res, 'Credit manager buckets fetched', { managers });
  } catch (error) {
    return sendServiceError(res, error);
  }
};

exports.updateCreditBuckets = async (req, res) => {
  try {
    assertSuperAdmin(req.user);
    const { rows, autoRebalance = true } = req.body || {};
    if (!Array.isArray(rows)) {
      return errorResponse(res, 'rows array is required', 400);
    }
    const creditBucketAdminService = require('../services/allocation/creditBucketAdminService');
    const result = await creditBucketAdminService.saveCreditManagerBuckets(rows, req.user.id);

    let rebalanceResult = null;
    if (autoRebalance) {
      const { reassignIneligibleCreditCases } = require('../services/allocation/creditAllocationService');
      rebalanceResult = await reassignIneligibleCreditCases(req.user.id).catch((err) => {
        console.error('[CreditBuckets] auto-rebalance failed:', err.message);
        return null;
      });
    }

    await clearCache(req.user.id);
    return successResponse(res, 'Credit manager buckets saved', {
      ...result,
      rebalancedCount: rebalanceResult?.reassignedCount || 0,
      reassignments: rebalanceResult?.reassignments || [],
    });
  } catch (error) {
    return sendServiceError(res, error);
  }
};

exports.rebalanceCreditBuckets = async (req, res) => {
  try {
    assertSuperAdmin(req.user);
    const { reassignIneligibleCreditCases } = require('../services/allocation/creditAllocationService');
    const result = await reassignIneligibleCreditCases(req.user.id);
    await clearCache(req.user.id);
    return successResponse(res, 'Credit allocations rebalanced', result);
  } catch (error) {
    return sendServiceError(res, error);
  }
};

exports.getCreditAllocationHistory = async (req, res) => {
  try {
    assertSuperAdmin(req.user);
    const creditBucketAdminService = require('../services/allocation/creditBucketAdminService');
    const data = await creditBucketAdminService.listAllocationHistory({
      page: req.query.page,
      limit: req.query.limit,
      bucket: req.query.bucket,
      search: req.query.search,
    });
    return successResponse(res, 'Credit allocation history fetched', data);
  } catch (error) {
    return sendServiceError(res, error);
  }
};

exports.getTelecallerReport = async (req, res) => {
  try {
    assertReportAccess(req.user);
    const data = await telecallerReportService.getTelecallerPerformance(parseReportQuery(req.query));
    return successResponse(res, 'Telecaller report fetched', data);
  } catch (error) {
    return sendServiceError(res, error);
  }
};

exports.getUnassignedTelecallerLeads = async (req, res) => {
  try {
    assertReportAccess(req.user);
    const { listUnassigned } = require('../services/allocation/allocationHelper');
    const { TELECALLER_OPEN } = require('../../loan/services/journey/reportStageMap');
    const pageResult = await listUnassigned({
      ownerColumn: 'assigned_to',
      openStatuses: TELECALLER_OPEN,
      filters: parseReportQuery(req.query),
    });
    const telecallers = await listStaffByRole('telecaller');
    return successResponse(res, 'Unassigned telecaller leads fetched', { ...pageResult, telecallers });
  } catch (error) {
    return sendServiceError(res, error);
  }
};

exports.getAssignedTelecallerLeads = async (req, res) => {
  try {
    assertReportAccess(req.user);
    const telecallerId = Number(req.query.telecallerId || req.query.telecaller_id || 0);
    if (!telecallerId) {
      return errorResponse(res, 'telecallerId is required', 400);
    }
    const { listAssignedByOwner } = require('../services/allocation/allocationHelper');
    const { TELECALLER_OPEN } = require('../../loan/services/journey/reportStageMap');
    const pageResult = await listAssignedByOwner({
      ownerColumn: 'assigned_to',
      openStatuses: TELECALLER_OPEN,
      ownerId: telecallerId,
      filters: parseReportQuery(req.query),
    });
    const telecallers = await listStaffByRole('telecaller');
    return successResponse(res, 'Assigned telecaller leads fetched', { ...pageResult, telecallers });
  } catch (error) {
    return sendServiceError(res, error);
  }
};

exports.markTelecallerAbsent = async (req, res) => {
  try {
    assertReportAccess(req.user);
    assertAssignRole(req.user);
    const telecallerId = Number(req.params.id);
    const result = await assignmentService.markTelecallerAbsent(telecallerId, req.user.id);
    await clearCache(req.user.id);
    await clearCache(telecallerId);
    return successResponse(res, 'Telecaller marked absent and open leads redistributed', result);
  } catch (error) {
    return sendServiceError(res, error);
  }
};

exports.markTelecallerAvailable = async (req, res) => {
  try {
    assertReportAccess(req.user);
    assertAssignRole(req.user);
    const telecallerId = Number(req.params.id);
    const result = await assignmentService.markTelecallerAvailable(telecallerId, req.user.id);
    await clearCache(req.user.id);
    await clearCache(telecallerId);
    return successResponse(res, 'Telecaller marked available', result);
  } catch (error) {
    return sendServiceError(res, error);
  }
};

exports.getUnderwriterReport = async (req, res) => {
  try {
    assertReportAccess(req.user);
    const data = await underwriterReportService.getUnderwriterPerformance(parseReportQuery(req.query));
    return successResponse(res, 'Underwriter report fetched', data);
  } catch (error) {
    return sendServiceError(res, error);
  }
};

exports.getUnassignedUnderwriterLeads = async (req, res) => {
  try {
    assertReportAccess(req.user);
    const pageResult = await underwriterAllocationService.listUnassignedUnderwriterLeads(parseReportQuery(req.query));
    const underwriters = await listStaffByRole('underwriter');
    return successResponse(res, 'Unassigned underwriter leads fetched', { ...pageResult, underwriters });
  } catch (error) {
    return sendServiceError(res, error);
  }
};

exports.assignUnderwriter = async (req, res) => {
  try {
    assertAssignRole(req.user);
    const { id } = req.params;
    const { adminId } = req.body || {};
    if (!adminId) return errorResponse(res, 'adminId is required', 400);
    const applicationId = await resolveApplicationRef(id);
    const result = await underwriterAllocationService.assignUnderwriter(applicationId, adminId, req.user.id);
    applicationCache.clearApplicationDetailCache(applicationId);
    await clearCache(req.user.id, { shared: false });
    await clearCache(adminId, { shared: false });
    return successResponse(res, 'Underwriter assigned', result);
  } catch (error) {
    return sendServiceError(res, error);
  }
};

exports.autoAssignUnderwriters = async (req, res) => {
  try {
    assertAssignRole(req.user);
    const result = await underwriterAllocationService.autoAssignUnderwriters(req.user.id);
    await clearCache(req.user.id, { shared: false });
    return successResponse(res, 'Underwriter auto-assignment complete', result);
  } catch (error) {
    return sendServiceError(res, error);
  }
};

exports.getOperationsReport = async (req, res) => {
  try {
    assertReportAccess(req.user);
    const data = await opsReportService.getOperationsPerformance(parseReportQuery(req.query));
    return successResponse(res, 'Operations report fetched', data);
  } catch (error) {
    return sendServiceError(res, error);
  }
};

exports.getUnassignedOpsLeads = async (req, res) => {
  try {
    assertReportAccess(req.user);
    const pageResult = await opsAllocationService.listUnassignedOpsLeads(parseReportQuery(req.query));
    const { OPS_ROLE_CODES } = require('../../loan/services/journey/reportStageMap');
    const managers = await listStaffByRole(OPS_ROLE_CODES);
    return successResponse(res, 'Unassigned operations leads fetched', { ...pageResult, managers });
  } catch (error) {
    return sendServiceError(res, error);
  }
};

exports.assignOpsManager = async (req, res) => {
  try {
    assertAssignRole(req.user);
    const { id } = req.params;
    const { adminId } = req.body || {};
    if (!adminId) return errorResponse(res, 'adminId is required', 400);
    const applicationId = await resolveApplicationRef(id);
    const result = await opsAllocationService.assignOpsManager(applicationId, adminId, req.user.id);
    applicationCache.clearApplicationDetailCache(applicationId);
    await clearCache(req.user.id, { shared: false });
    await clearCache(adminId, { shared: false });
    return successResponse(res, 'Operations manager assigned', result);
  } catch (error) {
    return sendServiceError(res, error);
  }
};

exports.autoAssignOpsManagers = async (req, res) => {
  try {
    assertAssignRole(req.user);
    const result = await opsAllocationService.autoAssignOpsManagers(req.user.id);
    await clearCache(req.user.id, { shared: false });
    return successResponse(res, 'Operations auto-assignment complete', result);
  } catch (error) {
    return sendServiceError(res, error);
  }
};

exports.getManagementFunnel = async (req, res) => {
  try {
    assertReportAccess(req.user);
    const data = await managementFunnelService.getManagementFunnel(parseReportQuery(req.query));
    return successResponse(res, 'Management funnel fetched', data);
  } catch (error) {
    return sendServiceError(res, error);
  }
};

exports.createReportExport = async (req, res) => {
  try {
    assertReportAccess(req.user);
    const reportExportService = require('../services/reports/reportExportService');
    const reportId = await reportExportService.createJob(
      req.user.id,
      req.body?.reportType,
      parseReportQuery(req.body || {})
    );
    reportExportService.startJob(reportId);
    return successResponse(res, 'Report is being prepared', { reportId, status: 'processing' });
  } catch (error) {
    return sendServiceError(res, error);
  }
};

exports.getReportExportStatus = async (req, res) => {
  try {
    assertReportAccess(req.user);
    const reportExportService = require('../services/reports/reportExportService');
    const job = await reportExportService.getJob(req.params.reportId, req.user.id);
    if (!job) return errorResponse(res, 'Report not found', 404);
    return successResponse(res, 'Report status', job);
  } catch (error) {
    return sendServiceError(res, error);
  }
};

exports.downloadReportExport = async (req, res) => {
  try {
    assertReportAccess(req.user);
    const reportExportService = require('../services/reports/reportExportService');
    const file = await reportExportService.downloadPath(req.params.reportId, req.user.id);
    if (!file) return errorResponse(res, 'Report not found', 404);
    return res.download(file.full, file.fileName);
  } catch (error) {
    return sendServiceError(res, error);
  }
};

exports.getJourneyPipeline = async (req, res) => {
  try {
    const { id, applicationId } = req.params;
    const appRef = id || applicationId;
    await assertStaffAppAccess(req, appRef);
    const resolved = await resolveApplicationRef(appRef);
    const data = await stageEventService.getJourneyPipeline(resolved);
    return successResponse(res, 'Application journey pipeline fetched', data);
  } catch (error) {
    return sendServiceError(res, error);
  }
};

exports.verifyCustomerReference = async (req, res) => {
  try {
    const { id, applicationId } = req.params;
    const appRef = id || applicationId;
    await assertStaffAppAccess(req, appRef);
    const { referenceId, status, remarks, recordingKey, recordingUrl, recording_key, recording_url } = req.body || {};
    if (!referenceId) {
      return errorResponse(res, 'referenceId is required', 400);
    }
    const result = await callLogService.verifyCustomerReference(req.user.id, appRef, {
      referenceId,
      status,
      remarks,
      recordingFile: req.file || null,
      recordingKey: recordingKey || recording_key || null,
      recordingUrl: recordingUrl || recording_url || null,
      actorRole: req.user?.role_code || req.user?.role,
    });
    applicationCache.clearApplicationDetailCache(appRef);
    await clearCache(req.user.id);
    return successResponse(res, 'Reference verification updated', result);
  } catch (error) {
    return sendServiceError(res, error);
  }
};
