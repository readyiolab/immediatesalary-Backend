const adminAuthService = require('../services/auth/authService');
const dashboardService = require('../services/dashboard/dashboardService');
const userService = require('../services/users/userService');
const applicationQueryService = require('../services/applications/applicationQueryService');
const assignmentService = require('../services/applications/assignmentService');
const callLogService = require('../services/applications/callLogService');
const documentService = require('../services/applications/documentService');
const activityLogService = require('../services/applications/activityLogService');
const applicationCache = require('../services/applications/applicationCache');
const applicationSectionService = require('../services/applications/applicationSectionService');
const applicationDocumentExtrasService = require('../services/applications/applicationDocumentExtrasService');
const disbursementService = require('../services/disbursement/disbursementService');
const disbursalSheetService = require('../services/disbursement/disbursalSheetService');
const repaymentAdminService = require('../services/repayment/repaymentAdminService');
const settingsService = require('../services/settings/settingsService');
const dlqService = require('../services/dlq/dlqService');
const misExportService = require('../services/mis/misExportService');
const adminNotificationService = require('../services/notifications/notificationService');
const account360Service = require('../services/account-360/account360Service');
const customerHistoryService = require('../services/account-360/customerHistoryService');
const loanAccountViewService = require('../services/account-360/loanAccountViewService');
const camService = require('../services/cam/camService');
const camCalculateService = require('../services/cam/camCalculateService');
const workflowReviewService = require('../services/workflow/workflowReviewService');
const creditAllocationService = require('../services/allocation/creditAllocationService');
const underwriterAllocationService = require('../services/allocation/underwriterAllocationService');
const opsAllocationService = require('../services/allocation/opsAllocationService');
const creditBucketAdminService = require('../services/allocation/creditBucketAdminService');
const creditManagerReportService = require('../services/reports/creditManagerReportService');
const telecallerReportService = require('../services/reports/telecallerReportService');
const underwriterReportService = require('../services/reports/underwriterReportService');
const opsReportService = require('../services/reports/opsReportService');
const managementFunnelService = require('../services/reports/managementFunnelService');
const axios = require('axios');
const db = require('../../../config/database');
const documentController = require('../../document/controllers/documentController');
const ledgerService = require('../../../services/finance/ledgerService');
const kycService = require('../../kyc/services/kycService');
const { successResponse, createdResponse, errorResponse, serverError, getClientIpAddress, sanitizeSearchQuery } = require('../../../utils/common/helpers');
const {
  setAdminAuthCookies,
  clearAdminAuthCookies,
  clearAuthCookies,
} = require('../../../utils/auth/cookieHelper');
const { resolveAdminRefreshToken } = require('../../../utils/auth/authCookieResolver');
const authService = require('../../auth/services/authService');
const loanService = require('../../loan/services/application/loanService');
const { clearCache, clearApplicationStakeholderCaches } = require('../../../middleware/cacheMiddleware');
const { resolveAdminRoleId, isUnrestrictedAdminView } = require('../../../utils/auth/adminRequestContext');
const { hideCustomerMobile, canDownloadMis, canViewCreditReports, canViewOpsReports, canFillApplication, maskCustomerMobileFields, staffRole } = require('../../../utils/identity/staffPii');
const { resolveApplicationRef } = require('../../../utils/loan/resolveApplicationRef');

function sendServiceError(res, error) {
  if (error?.statusCode) {
    return errorResponse(res, error.message, error.statusCode);
  }
  if (String(error?.message || '').includes('not found')) {
    return errorResponse(res, error.message, 404);
  }
  return serverError(res, error);
}

async function assertStaffAppAccess(req, applicationRef) {
  const id = await resolveApplicationRef(applicationRef);
  await creditAllocationService.assertCreditManagerAccess(id, req.user, null, {
    readOnly: req.method === 'GET',
  });
  return id;
}

module.exports = {
  adminAuthService,
  dashboardService,
  userService,
  applicationQueryService,
  assignmentService,
  callLogService,
  documentService,
  activityLogService,
  applicationCache,
  applicationSectionService,
  applicationDocumentExtrasService,
  disbursementService,
  disbursalSheetService,
  repaymentAdminService,
  settingsService,
  dlqService,
  misExportService,
  adminNotificationService,
  account360Service,
  customerHistoryService,
  loanAccountViewService,
  camService,
  camCalculateService,
  workflowReviewService,
  creditAllocationService,
  underwriterAllocationService,
  opsAllocationService,
  creditBucketAdminService,
  creditManagerReportService,
  telecallerReportService,
  underwriterReportService,
  opsReportService,
  managementFunnelService,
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
  hideCustomerMobile,
  canDownloadMis,
  canViewCreditReports,
  canViewOpsReports,
  canFillApplication,
  maskCustomerMobileFields,
  staffRole,
  resolveApplicationRef,
  sendServiceError,
  assertStaffAppAccess,
};
