const express = require('express');
const router = express.Router();
const adminController = require('../controllers/adminController');
const disbursalSheetController = require('../controllers/disbursalSheetController');
const repaymentController = require('../../loan/controllers/repaymentController');
const reconciliationController = require('../controllers/reconciliationController');
const multer = require('multer');
const uploadMemory = multer({ storage: multer.memoryStorage() });
const uploadCallRecording = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 20 * 1024 * 1024 },
    fileFilter: (_req, file, cb) => {
        const { isAllowedCallRecording, resolveAudioMime } = require('../../../config/uploadValidation');
        if (!isAllowedCallRecording(file)) {
            return cb(new Error('Please upload an audio recording. MP3, M4A, WAV, OGG, AAC, AMR, 3GP, FLAC, WebM and similar formats are supported.'));
        }
        file.mimetype = resolveAudioMime(file.originalname, file.mimetype) || file.mimetype || 'audio/mpeg';
        cb(null, true);
    },
});
const { authenticate, adminOnly, superAdminOnly, operatorAdminOnly, logAdminActivity } = require('../../../middleware/authMiddleware');
const { adminLimiter } = require('../../../middleware/rateLimiter');
const { uploadDocument, uploadEsignDocument, uploadVideo } = require('../../../config/upload');
const { attachUploadUserId } = require('../../../middleware/uploadUserContext');
const {
  adminRegisterWithPasswordValidator,
  adminLoginWithPasswordValidator,
  changePasswordValidator,
  setPasswordValidator,
  updateUserStatusValidator,
  updateLoanStatusValidator,
  paginationValidator,
  uploadSalarySlipValidator,
  uploadEsignDocumentValidator,
  uploadBankStatementValidator,
  updateSalaryDateValidator,
  updateRepaymentDueDateValidator,
  overrideRepaymentStatusValidator,
  eligibilityExceptionsValidator,
} = require('../validators/adminValidators');
const breAdminRoutes = require('./breadminRoutes');
const roleRoutes = require('./roleRoutes');
const { cacheMiddleware, clearCache, clearApplicationStakeholderCaches } = require('../../../middleware/cacheMiddleware');
const {
  initRequestPhaseTiming,
  timedMiddleware,
  markResolveMs,
} = require('../../../middleware/requestPhaseTiming');

// ==========================================
// CACHE INVALIDATION HELPER
// ==========================================
/**
 * Force clear the admin's personal cache after a state update
 */
const { resolveApplicationRef } = require('../../../utils/loan/resolveApplicationRef');
const { clearApplicationDetailCache } = require('../services/applications/applicationCache');

/** Accept application_number or legacy numeric id in URL params */
router.param('applicationId', async (req, res, next, value) => {
  const t0 = Date.now();
  try {
    const id = await resolveApplicationRef(value);
    req.params.applicationId = String(id);
    markResolveMs(req, t0);
    next();
  } catch {
    markResolveMs(req, t0);
    return res.status(404).json({ status: 0, message: 'Application not found' });
  }
});

const resolveApplicationIdParam = async (req, res, next) => {
  const raw = req.params.id;
  if (!raw) return next();
  const t0 = Date.now();
  try {
    const id = await resolveApplicationRef(raw);
    req.params.id = String(id);
    markResolveMs(req, t0);
    next();
  } catch {
    markResolveMs(req, t0);
    return res.status(404).json({ status: 0, message: 'Application not found' });
  }
};

const handleClearCache = async (req, res, next) => {
  try {
    if (req.user && req.user.id) {
      await clearCache(req.user.id);
    }
    const applicationId = req.params.applicationId || req.params.id;
    if (applicationId) {
      clearApplicationDetailCache(applicationId);
      await clearApplicationStakeholderCaches(applicationId, req.user?.id);
    }
    next();
  } catch (err) {
    console.error('Cache clear error:', err);
    next(); // Don't block the request if cache fails
  }
};

/** One application's detail only — do not bust shared admin lists. */
const clearAppDetailCacheOnly = async (req, res, next) => {
  try {
    const applicationId = req.params.applicationId || req.params.id;
    if (applicationId) {
      clearApplicationDetailCache(applicationId);
    }
    if (req.user?.id) {
      await clearCache(req.user.id, { shared: false });
    }
    next();
  } catch (err) {
    console.error('App detail cache clear error:', err);
    next();
  }
};

/** Queues of the people on this case. Does not bump the shared admin cache. */
const clearQueueCaches = async (req, res, next) => {
  try {
    const applicationId = req.params.applicationId || req.params.id;
    if (applicationId) {
      clearApplicationDetailCache(applicationId);
      await clearApplicationStakeholderCaches(applicationId, req.user?.id);
    } else if (req.user?.id) {
      await clearCache(req.user.id, { shared: false });
    }
    next();
  } catch (err) {
    console.error('Queue cache clear error:', err);
    next();
  }
};

const clearAdminSharedCacheOnly = async (req, res, next) => {
  try {
    await clearCache('admin_shared');
    next();
  } catch (err) {
    console.error('Admin shared cache clear error:', err);
    next();
  }
};

// ==========================================
// PUBLIC ADMIN AUTH ROUTES (No authentication required)
// ==========================================

// Admin Login - Email/Password (IP-keyed until session exists)
router.post('/auth/login', adminLimiter, adminLoginWithPasswordValidator, adminController.adminLoginWithPassword);
router.post('/auth/2fa/enroll', adminLimiter, adminController.adminStart2FAEnrollment);
router.post('/auth/2fa/confirm', adminLimiter, adminController.adminConfirm2FAEnrollment);
router.post('/auth/2fa/verify', adminLimiter, adminController.adminVerify2FALogin);
router.post('/auth/2fa/email-otp', adminLimiter, adminController.adminSend2FAEmailOtp);

// Admin token refresh (uses adminRefreshToken cookie)
router.post('/auth/token/refresh', adminLimiter, adminController.adminRefreshToken);

// ==========================================
// BRE ROUTES (Has its own authentication)
// ==========================================
router.use('/bre', adminLimiter, breAdminRoutes);

// ==========================================
// ROLE MANAGEMENT ROUTES (Has its own authentication)
// ==========================================
router.use('/roles', adminLimiter, roleRoutes);

// Permission catalog
const { getCatalog } = require('../../../config/permissionCatalog');

router.get('/permissions/catalog', authenticate, adminOnly, adminLimiter, cacheMiddleware(600), (req, res) => {
  res.json({ status: 1, message: 'Permission catalog fetched', data: getCatalog() });
});

// Admin List (for assignment)
router.get('/admins', authenticate, adminOnly, adminLimiter, cacheMiddleware(300), adminController.getAdmins);

// ==========================================
// PROTECTED ADMIN ROUTES (Authentication + Admin role required)
// ==========================================
router.use(initRequestPhaseTiming);
router.use(timedMiddleware('authMs', authenticate));
router.use(timedMiddleware('authMs', adminOnly));
router.use(adminLimiter);
router.use(logAdminActivity);

// Logout
router.post('/auth/logout', adminController.adminLogout);
router.get('/auth/2fa/status', adminController.admin2FAStatus);
router.post('/auth/2fa/disable', adminController.adminDisable2FA);
router.get('/auth/sessions', adminController.adminListOwnSessions);
router.post('/auth/sessions/:sessionId/revoke', adminController.adminRevokeOwnSession);

router.get('/security/summary', adminController.adminSecuritySummary);
router.get('/security/audit', adminController.adminSecurityAudit);
router.get('/security/audit/:id', adminController.adminSecurityEvent);
router.get('/security/sessions', adminController.adminSecuritySessions);
router.post('/security/sessions/:sessionId/revoke', adminController.adminSecurityRevokeSession);
router.post('/security/admins/:adminId/suspend', adminController.adminSecuritySuspend);
router.post('/security/admins/:adminId/reset-2fa', adminController.adminResetStaff2FA);
router.get('/security/policies', adminController.adminSecurityPolicies);
router.put('/security/policies/:roleId', adminController.adminUpdateSecurityPolicy);

// Password Management
router.post('/auth/change-password', changePasswordValidator, adminController.changeAdminPassword);
router.post('/auth/set-password', setPasswordValidator, adminController.setAdminPassword);

// Dashboard
router.get('/dashboard', cacheMiddleware(120), adminController.getDashboardStats);
router.get('/profile', cacheMiddleware(300), adminController.getProfile); // 5 min cache
router.get('/me/share-link', adminController.getMyShareLink);

// Employee referral UTM links (separate from CM share)
router.get('/employee-referral-links', adminController.listEmployeeReferralLinks);
router.post('/employee-referral-links', clearAdminSharedCacheOnly, adminController.createEmployeeReferralLink);
router.patch('/employee-referral-links/:id', clearAdminSharedCacheOnly, adminController.updateEmployeeReferralLink);
router.get('/employee-referral-links/:id/applications', adminController.listEmployeeReferralApplications);

// Users management
router.get('/users', paginationValidator, cacheMiddleware(30), adminController.getAllUsers);
router.get('/users/in-progress', paginationValidator, cacheMiddleware(30), adminController.getUsersInProgress);
router.get('/users/:userId', cacheMiddleware(60), adminController.getUserDetails);
router.patch('/users/:userId/status', updateUserStatusValidator, adminController.updateUserStatus);
router.post('/users/:userId/send-office-otp', adminController.sendOfficeEmailOTP);
router.post('/users/:userId/verify-office-otp', adminController.verifyOfficeEmailOTP);
router.post('/users/:userId/verify-office-email-api', adminController.verifyOfficeEmailViaAPI);
// Loan applications management
router.get('/applications', paginationValidator, cacheMiddleware(120), adminController.getAllLoanApplications);
router.get('/applications/counts', cacheMiddleware(120), adminController.getApplicationCounts);
router.get('/lookups/cities', cacheMiddleware(300), adminController.getLookupCities);
router.get('/lookups/states', cacheMiddleware(300), adminController.getLookupStates);
router.get('/lookups/credit-managers', cacheMiddleware(300), adminController.getLookupCreditManagers);
router.get('/customers/lookup', cacheMiddleware(15), adminController.lookupCustomerHistory);
router.get('/customers/existing', adminController.lookupExistingCustomer);
router.get('/customers/:customerCode/history', cacheMiddleware(15), adminController.lookupCustomerHistory);
router.get('/reports/credit-managers', cacheMiddleware(120), adminController.getCreditManagerReport);
router.get('/reports/credit-managers/unassigned', cacheMiddleware(15), adminController.getUnassignedCreditLeads);
router.get('/reports/telecallers', cacheMiddleware(120), adminController.getTelecallerReport);
router.get('/reports/telecallers/unassigned', cacheMiddleware(15), adminController.getUnassignedTelecallerLeads);
router.get('/reports/telecallers/assigned', cacheMiddleware(15), adminController.getAssignedTelecallerLeads);
router.post('/telecallers/:id/mark-absent', handleClearCache, adminController.markTelecallerAbsent);
router.post('/telecallers/:id/mark-available', handleClearCache, adminController.markTelecallerAvailable);
router.get('/reports/underwriters', cacheMiddleware(120), adminController.getUnderwriterReport);
router.get('/reports/underwriters/unassigned', cacheMiddleware(15), adminController.getUnassignedUnderwriterLeads);
router.get('/reports/operations', cacheMiddleware(120), adminController.getOperationsReport);
router.get('/reports/operations/unassigned', cacheMiddleware(15), adminController.getUnassignedOpsLeads);
router.get('/reports/management-funnel', cacheMiddleware(120), adminController.getManagementFunnel);
router.post('/reports/exports', adminController.createReportExport);
router.get('/reports/exports/:reportId/download', adminController.downloadReportExport);
router.get('/reports/exports/:reportId', adminController.getReportExportStatus);
router.get(
  '/eligibility-exceptions',
  eligibilityExceptionsValidator,
  cacheMiddleware(60),
  adminController.listEligibilityExceptions
);

// Repayment management
router.get('/repayments', paginationValidator, cacheMiddleware(60), adminController.getAllRepayments);
router.get('/applications/:applicationId/repayments', repaymentController.getRepaymentDetails);
router.post('/repayments/:repaymentId/verify', repaymentController.adminVerifyRepayment);
router.post('/repayments/reconcile', (req, res, next) => {
    uploadReconcile.single('file')(req, res, (err) => {
        if (!err) return next();
        const message =
            err.code === 'LIMIT_FILE_SIZE'
                ? 'File too large. Maximum upload size is 5 MB.'
                : err.message || 'Invalid file upload';
        return res.status(400).json({ status: 0, message });
    });
}, reconciliationController.reconcileStatement);
router.get('/repayments/reconcile/batches', reconciliationController.listReconciliationBatches);
router.get('/repayments/reconcile/batches/:batchId', reconciliationController.getReconciliationBatch);
router.post('/repayments/reconcile/commit', operatorAdminOnly, clearAdminSharedCacheOnly, reconciliationController.commitReconciliation);
router.post('/applications/:applicationId/prepayment-calculate', repaymentController.calculatePrepayment);

// ==========================================
// TELECALLER / ASSISTED MODE ROUTES
// ==========================================
router.post('/applications/:id/assign', resolveApplicationIdParam, clearQueueCaches, adminController.assignApplication);
router.post('/applications/:id/assign-credit', resolveApplicationIdParam, clearQueueCaches, adminController.assignCreditManager);
router.post('/applications/assign-credit-batch', clearQueueCaches, adminController.assignCreditManagersBatch);
router.post('/applications/:id/assign-underwriter', resolveApplicationIdParam, clearQueueCaches, adminController.assignUnderwriter);
router.post('/applications/:id/assign-ops', resolveApplicationIdParam, clearQueueCaches, adminController.assignOpsManager);
router.post('/applications/assign-batch', clearQueueCaches, adminController.assignBatchApplications);
router.post('/applications/auto-assign', clearQueueCaches, adminController.autoAssignApplications);
router.post('/applications/reassign-telecaller', clearQueueCaches, adminController.reassignTelecallerApplications);
router.post('/applications/auto-assign-credit', clearQueueCaches, adminController.autoAssignCreditManagers);
router.get('/credit-buckets', cacheMiddleware(30), adminController.getCreditBuckets);
router.put('/credit-buckets', handleClearCache, adminController.updateCreditBuckets);
router.post('/credit-buckets/rebalance', handleClearCache, adminController.rebalanceCreditBuckets);
router.get('/credit-buckets/allocation-history', cacheMiddleware(15), adminController.getCreditAllocationHistory);
router.post('/applications/auto-assign-underwriter', clearQueueCaches, adminController.autoAssignUnderwriters);
router.post('/applications/auto-assign-ops', clearQueueCaches, adminController.autoAssignOpsManagers);
router.post('/applications/:id/lock', resolveApplicationIdParam, adminController.lockApplication);
router.post('/applications/:id/unlock', resolveApplicationIdParam, adminController.unlockApplication);
router.post(
  '/applications/:applicationId/ensure-assisted-token',
  adminController.ensureAssistedToken
);
router.get('/telecaller/stats', cacheMiddleware(30), adminController.getTelecallerDashboardStats);
router.post('/applications/sla-cleanup', adminController.reassignStagnantApplications);
router.post('/calls/log', uploadCallRecording.single('recording'), adminController.logCall);
router.get('/applications/:id/call-logs', resolveApplicationIdParam, cacheMiddleware(60), adminController.getCallLogs);
router.post(
  '/applications/:id/verify-reference',
  resolveApplicationIdParam,
  uploadCallRecording.single('recording'),
  handleClearCache,
  adminController.verifyCustomerReference
);
router.post('/applications/assisted-submit', adminController.submitAssistedApplication);

// User management with comprehensive details
router.get('/users-details', paginationValidator, cacheMiddleware(60), adminController.getAllUsersWithDetails);
router.get('/users-ready-to-apply', paginationValidator, cacheMiddleware(60), adminController.getUsersReadyToApply);
router.get('/applications/by-token/:token', adminController.getApplicationByToken);
router.get('/applications/:applicationId/progress', cacheMiddleware(15), adminController.getApplicationProgress);
router.get('/applications/:applicationId/loan-account-view', cacheMiddleware(30), adminController.getLoanAccountView);

// Account 360 hub (LAN / application ref)
router.get('/accounts/:accountRef/360', cacheMiddleware(15), adminController.getAccount360);
router.post('/accounts/:accountRef/ptp', adminController.createAccountPtp);
router.patch('/accounts/:accountRef/ptp/:ptpId/status', adminController.updateAccountPtpStatus);
router.post('/accounts/:accountRef/part-payments', adminController.recordAccountPartPayment);
router.post('/accounts/:accountRef/settlements', adminController.requestAccountSettlement);
router.patch('/accounts/:accountRef/settlements/:settlementId/action', adminController.actionAccountSettlement);
router.post('/accounts/:accountRef/settlements/:settlementId/payment', adminController.recordAccountSettlementPayment);
router.post('/accounts/:accountRef/penalty-waivers', adminController.requestAccountPenaltyWaiver);
router.patch('/accounts/:accountRef/penalty-waivers/:waiverId/action', adminController.actionAccountPenaltyWaiver);
router.post('/accounts/:accountRef/remarks', adminController.addAccountRemark);
router.post('/accounts/:accountRef/noc/issue', adminController.issueAccountNoc);
router.post('/accounts/:accountRef/noc/reissue', adminController.reissueAccountNoc);
router.post('/accounts/:accountRef/settlement-letter/reissue', adminController.reissueAccountSettlementLetter);
router.get('/applications/:applicationId/documents', cacheMiddleware(30), adminController.getApplicationDocumentsSection);
router.get('/applications/:applicationId/kyc', cacheMiddleware(30), adminController.getApplicationKycSection);
router.get('/applications/:applicationId/bank', cacheMiddleware(30), adminController.getApplicationBankSection);
router.get('/applications/:applicationId/journey', cacheMiddleware(30), adminController.getApplicationJourneySection);
router.get('/applications/:applicationId/loan-history', cacheMiddleware(30), adminController.getApplicationLoanHistory);
router.get('/applications/:applicationId/cam', cacheMiddleware(15), adminController.getApplicationCam);
router.post('/applications/:applicationId/cam/calculate', handleClearCache, adminController.calculateApplicationCam);
router.get('/applications/:applicationId/cam/versions/:versionId', cacheMiddleware(30), adminController.getApplicationCamVersion);
router.put('/applications/:applicationId/cam', handleClearCache, adminController.saveApplicationCam);
router.post('/applications/:applicationId/submit-to-underwriter', handleClearCache, adminController.submitApplicationToUnderwriter);
router.post('/applications/:applicationId/return-to-credit-manager', handleClearCache, adminController.returnApplicationToCreditManager);
router.post('/applications/:applicationId/underwriter-approve', handleClearCache, adminController.approveApplicationByUnderwriter);
router.get('/applications/:applicationId/workflow-history', cacheMiddleware(15), adminController.getApplicationWorkflowHistory);
router.get('/applications/:applicationId/journey-pipeline', cacheMiddleware(15), adminController.getJourneyPipeline);
router.get('/applications/:applicationId', cacheMiddleware(60), adminController.getLoanApplicationDetails);
router.get('/applications/:applicationId/unmasked-pan', adminController.getUnmaskedPan);
router.get('/applications/:id/history', resolveApplicationIdParam, paginationValidator, cacheMiddleware(60), adminController.getLoanAuditLogs);
router.get('/applications/:id/status-history', resolveApplicationIdParam, cacheMiddleware(30), adminController.getApplicationStatusHistory);
router.patch('/applications/:applicationId/status', handleClearCache, updateLoanStatusValidator, adminController.updateLoanApplicationStatus);
router.patch('/applications/:applicationId/upi', handleClearCache, require('../validators/adminValidators').updateUPIValidator, adminController.updateUPIId);
router.patch('/applications/:applicationId/bank-details', handleClearCache, require('../validators/adminValidators').updateDisbursalBankValidator, adminController.updateDisbursalBankDetails);

// Fraud review queue (Phase B)
router.get('/fraud/assessments', authenticate, adminOnly, cacheMiddleware(15), adminController.listFraudAssessments);
router.get('/fraud/applications/:applicationId', authenticate, adminOnly, cacheMiddleware(15), adminController.getApplicationFraudAssessments);
router.post('/fraud/applications/:applicationId/rerun', authenticate, adminOnly, handleClearCache, adminController.rerunApplicationFraud);
router.post('/fraud/assessments/:assessmentId/clear', authenticate, adminOnly, handleClearCache, adminController.clearFraudAssessment);
router.post('/fraud/assessments/:assessmentId/review', authenticate, adminOnly, handleClearCache, adminController.reviewFraudAssessment);

// Blocked identifiers (IP / device / PAN / etc.) — Item 8 app perimeter
router.get('/blocked-identifiers', cacheMiddleware(30), adminController.listBlockedIdentifiers);
router.post('/blocked-identifiers', operatorAdminOnly, clearAdminSharedCacheOnly, adminController.addBlockedIdentifier);
router.delete('/blocked-identifiers/:id', operatorAdminOnly, clearAdminSharedCacheOnly, adminController.removeBlockedIdentifier);

// Disbursement
router.post('/applications/:applicationId/disburse', handleClearCache, adminController.initiateDisbursement);
router.post('/applications/:applicationId/punch-disbursal', handleClearCache, adminController.punchDisbursalByApplication);
router.post('/applications/:applicationId/verify-bank', handleClearCache, adminController.verifyBankDetails);
router.post('/applications/:applicationId/complete-esign', handleClearCache, adminController.completeEsign);

// Disbursal Sheet (bank export + punch)
router.get('/disbursal-sheet/eligible', paginationValidator, disbursalSheetController.listEligible);
router.get('/disbursal-sheet/batches', disbursalSheetController.listBatches);
router.get('/disbursal-sheet/mis-export', disbursalSheetController.exportMis);
router.get('/disbursal-sheet', paginationValidator, disbursalSheetController.listSheet);
router.post('/disbursal-sheet/move', handleClearCache, disbursalSheetController.moveToSheet);
router.post('/disbursal-sheet/applications/:applicationId/action', handleClearCache, disbursalSheetController.updatePayoutCase);
router.post('/disbursal-sheet/export-selected', handleClearCache, disbursalSheetController.exportSelected);
router.post('/disbursal-sheet/bulk-punches/validate', disbursalSheetController.validateBulkPunch);
router.post('/disbursal-sheet/bulk-punches', disbursalSheetController.createBulkPunch);
router.get('/disbursal-sheet/bulk-punches/:batchId/items', disbursalSheetController.getBulkPunchItems);
router.post('/disbursal-sheet/bulk-punches/:batchId/retry', disbursalSheetController.retryBulkPunch);
router.post('/disbursal-sheet/bulk-punches/:batchId/cancel', disbursalSheetController.cancelBulkPunch);
router.get('/disbursal-sheet/bulk-punches/:batchId', disbursalSheetController.getBulkPunch);
router.get('/disbursal-sheet/:batchId/export', handleClearCache, disbursalSheetController.exportBatch);
router.post('/disbursal-sheet/:disbursementId/punch', handleClearCache, disbursalSheetController.punch);
router.post('/disbursal-sheet/:disbursementId/fail', handleClearCache, disbursalSheetController.fail);

// Video Declaration Management (Strict Loan Journey)
router.get('/video-declarations', paginationValidator, cacheMiddleware(60), adminController.getVideoDeclarations);
router.post('/applications/:applicationId/verify-video', handleClearCache, adminController.verifyVideoDeclaration);
router.post(
  '/applications/:applicationId/video-declaration',
  attachUploadUserId,
  uploadVideo.single('file'),
  handleClearCache,
  adminController.uploadVideoDeclarationAdmin
);
router.post(
  '/applications/:applicationId/video-declaration/link',
  handleClearCache,
  require('../../loan/controllers/videoDeclarationLinkController').createLink
);
router.post('/applications/:applicationId/salary-slip', attachUploadUserId, uploadDocument.single('file'), uploadSalarySlipValidator, handleClearCache, adminController.uploadSalarySlip);
router.delete('/applications/:applicationId/salary-slip/:slipId', handleClearCache, adminController.deleteSalarySlip);
router.post('/applications/:applicationId/esign-document', attachUploadUserId, uploadEsignDocument.single('file'), uploadEsignDocumentValidator, handleClearCache, adminController.uploadEsignDocument);
router.post('/applications/:applicationId/bank-statement', attachUploadUserId, uploadDocument.single('file'), uploadBankStatementValidator, handleClearCache, adminController.uploadBankStatement);
router.patch('/applications/:applicationId/bank-statement/:statementId/password', handleClearCache, adminController.updateBankStatementPassword);
router.post('/applications/:applicationId/residence-proof', attachUploadUserId, uploadDocument.single('file'), handleClearCache, adminController.uploadResidenceProofAdmin);
router.post('/applications/:applicationId/other-document', attachUploadUserId, uploadDocument.single('file'), clearAppDetailCacheOnly, adminController.uploadOtherDocument);
router.delete('/applications/:applicationId/other-document/:documentId', clearAppDetailCacheOnly, adminController.deleteOtherDocument);
router.patch('/applications/:applicationId/other-document/:documentId', adminController.renameOtherDocument);
router.get('/applications/:applicationId/document-remarks', adminController.listDocumentRemarks);
router.post('/applications/:applicationId/document-remarks', clearAppDetailCacheOnly, adminController.upsertDocumentRemark);
router.delete('/applications/:applicationId/document-remarks/:remarkId', clearAppDetailCacheOnly, adminController.deleteDocumentRemark);

// Customer Document Requests via WhatsApp / Web Link
const documentRequestController = require('../../document/controllers/documentRequestController');
router.get('/document-requests/supported-types', documentRequestController.getSupportedTypes);
router.post('/applications/:applicationId/document-requests', clearAppDetailCacheOnly, documentRequestController.createRequest);
router.get('/applications/:applicationId/document-requests', documentRequestController.listRequests);
router.patch('/document-requests/:requestId', clearAppDetailCacheOnly, documentRequestController.updateRequestStatus);
router.patch('/document-requests/:requestId/items/:itemId', clearAppDetailCacheOnly, documentRequestController.updateItemStatus);

router.post('/applications/:applicationId/references', handleClearCache, adminController.addApplicationReference);
router.put('/applications/:applicationId/references/:referenceId', handleClearCache, adminController.updateApplicationReference);
router.delete('/applications/:applicationId/references/:referenceId', handleClearCache, adminController.deleteApplicationReference);
router.post('/applications/:applicationId/references/:referenceId/mobile-name-lookup', adminController.lookupReferenceMobileName);
router.patch('/applications/:applicationId/applicant-profile', handleClearCache, adminController.updateApplicantProfileFields);
router.patch('/applications/:applicationId/primary-mobile', handleClearCache, adminController.updatePrimaryMobile);

// Document Downloads
router.get('/applications/:applicationId/documents/sanction-letter', adminController.getSanctionLetter);
router.get('/applications/:applicationId/documents/loan-agreement', adminController.getLoanAgreement);
router.get('/applications/:applicationId/documents/cam', adminController.getCAM);

// Activity logs
router.get('/activity-logs', cacheMiddleware(120), adminController.getActivityLogs);

// ==========================================
// LEDGER BOOK (Phase 5)
// ==========================================
router.get('/ledger', cacheMiddleware(60), adminController.getLedgerEntries);
router.get('/ledger/summary', cacheMiddleware(60), adminController.getFinancialSummary);
router.get('/ledger/accounts', cacheMiddleware(60), adminController.getAccountBreakdown);
router.get('/ledger/loan/:loanId', cacheMiddleware(60), adminController.getLoanLedger);
router.post('/ledger/adjustment', operatorAdminOnly, adminController.postLedgerAdjustment);
router.get('/ledger/export', adminController.exportLedgerCSV);

// Settings (Super Admin only)
router.get('/settings', cacheMiddleware(300), adminController.getAllSettings);
router.patch('/settings', operatorAdminOnly, clearAdminSharedCacheOnly, adminController.updateSettings);

// Easebuzz AutoCollect merchant credentials, Mandates, Debits and Scheduler
// eNACH / Auto-Debit Center: any active admin (incl. collection_manager / executive)
router.get('/payment-gateway', adminOnly, adminController.getPaymentGatewaySettings);
router.patch('/payment-gateway', adminOnly, clearAdminSharedCacheOnly, adminController.updatePaymentGatewaySettings);
router.get('/payment-gateway/mandates', adminOnly, adminController.getEasebuzzMandates);
router.get('/payment-gateway/overdue-collections', adminOnly, adminController.getOverdueMandateCollections);
router.get('/payment-gateway/collection-settings', adminOnly, adminController.getEnachCollectionSettings);
router.patch('/payment-gateway/collection-settings', adminOnly, clearAdminSharedCacheOnly, adminController.updateEnachCollectionSettings);
router.get('/payment-gateway/collection-calendar', adminOnly, adminController.getEnachCollectionCalendar);
router.get('/payment-gateway/collection-dues', adminOnly, adminController.getEnachCollectionDues);
router.get('/payment-gateway/collection-summary', adminOnly, adminController.getEnachCollectionSummary);
router.post('/payment-gateway/collection-validate', adminOnly, adminController.validateEnachCollection);
router.get('/payment-gateway/collection-alerts', adminOnly, adminController.getEnachCollectionAlerts);
router.patch('/payment-gateway/collection-alerts/:id', adminOnly, clearAdminSharedCacheOnly, adminController.updateEnachCollectionAlert);
router.post('/payment-gateway/mandates/:id/sync', adminOnly, adminController.syncEasebuzzMandateLive);
router.post('/payment-gateway/mandates/sync-live', adminOnly, adminController.syncEasebuzzMandateLive);
router.post('/payment-gateway/upi-mandate/s2s', adminOnly, adminController.createUpiMandateS2S);
router.post('/payment-gateway/debits/initiate', adminOnly, adminController.initiateEasebuzzDebit);
router.post('/payment-gateway/debits/bulk-initiate', adminOnly, adminController.bulkInitiateEasebuzzDebits);
router.post('/payment-gateway/debits/cancel', adminOnly, clearAdminSharedCacheOnly, adminController.cancelEasebuzzDebit);
router.post('/payment-gateway/debits/bulk-cancel', adminOnly, clearAdminSharedCacheOnly, adminController.bulkCancelEasebuzzDebits);
router.post('/payment-gateway/auto-debit/run', adminOnly, adminController.runAutoDebitNow);
router.get('/payment-gateway/debits', adminOnly, adminController.getEasebuzzDebits);
router.get('/payment-gateway/debits/:idOrMrn', adminOnly, adminController.getEasebuzzDebitDetails);
router.post('/payment-gateway/scheduler', adminOnly, adminController.createEasebuzzScheduler);
router.post('/payment-gateway/scheduler/:schedulerId/status', adminOnly, adminController.updateEasebuzzSchedulerStatus);
router.post('/payment-gateway/scheduler/:schedulerId/update', adminOnly, adminController.editEasebuzzScheduler);
router.get('/payment-gateway/scheduler/:schedulerId/report', adminOnly, adminController.getEasebuzzSchedulerReport);

// Credit / re-loan policy (vault password when BRE_POLICY_VAULT_PASSWORD is set)
const creditPolicyController = require('../controllers/creditPolicyController');
const { requireBrePolicyVault } = require('../../../middleware/brePolicyVaultMiddleware');
router.get('/credit-policy/settings', requireBrePolicyVault, cacheMiddleware(300), creditPolicyController.getCreditPolicySettings);
router.patch('/credit-policy/settings', requireBrePolicyVault, operatorAdminOnly, clearAdminSharedCacheOnly, creditPolicyController.updateCreditPolicySettings);
router.get('/users/:userId/credit-policy', creditPolicyController.getUserCreditPolicy);
router.get('/users/:userId/reloan', creditPolicyController.getUserReloanStatus);
router.post('/users/:userId/reloan', creditPolicyController.startUserReloan);
router.post('/users/:userId/credit-policy/clear-cooloff', creditPolicyController.clearUserCoolOff);
router.post('/users/:userId/credit-policy/restore', creditPolicyController.restoreUserCreditEligibility);

// MIS Export
router.get('/mis-export', adminController.exportMIS);

// ==========================================
// USER PROGRESS TRACKING (NEW)
// ==========================================
router.get('/users/progress/all', paginationValidator, cacheMiddleware(60), adminController.getAllUsersWithProgress);
router.get('/users/progress/:userId', cacheMiddleware(60), adminController.getUserCompleteDetails);

// ==========================================
// SUPER ADMIN OVERRIDES (NEW)
// ==========================================
router.patch('/users/:userId/salary-date', operatorAdminOnly, updateSalaryDateValidator, adminController.updateSalaryDate);
router.patch('/repayments/:repaymentId/due-date', operatorAdminOnly, updateRepaymentDueDateValidator, adminController.updateRepaymentDueDate);
router.patch('/repayments/:repaymentId/status-override', operatorAdminOnly, overrideRepaymentStatusValidator, adminController.overrideRepaymentStatus);

// ==========================================
// USER ACTIVITY TRACKING (NEW - Super Admin Only)
// ==========================================
router.get('/user-activity', operatorAdminOnly, adminController.getUserActivityLogs);

// Admin Registration (Super Admin Only)
router.post('/auth/register', superAdminOnly, adminRegisterWithPasswordValidator, adminController.adminRegisterWithPassword);


// ==========================================
// BLOCKED LOCATIONS MANAGEMENT
// ==========================================
router.get('/blocked-locations', cacheMiddleware(3600), adminController.getBlockedLocations);
router.post('/blocked-locations', operatorAdminOnly, clearAdminSharedCacheOnly, adminController.addBlockedLocation);
router.delete('/blocked-locations/:id', operatorAdminOnly, clearAdminSharedCacheOnly, adminController.removeBlockedLocation);

// ==========================================
// BLACKLISTED CUSTOMERS MANAGEMENT
// ==========================================
router.get('/blacklisted-customers/suggestions', cacheMiddleware(120), adminController.getBlacklistUserSuggestions);
router.get('/blacklisted-customers', cacheMiddleware(60), adminController.getBlacklistedCustomers);
router.post('/blacklisted-customers', clearAdminSharedCacheOnly, adminController.addBlacklistedCustomer);
router.delete('/blacklisted-customers/:id', operatorAdminOnly, clearAdminSharedCacheOnly, adminController.removeBlacklistedCustomer);
router.post('/applications/:applicationId/blacklist', clearAdminSharedCacheOnly, adminController.blacklistFromApplication);

// ==========================================
// CASE MANAGEMENT & TICKETS
// ==========================================
const caseController = require('../controllers/caseController');

router.get('/cases', cacheMiddleware(30), caseController.getCases);
router.post('/cases', handleClearCache, caseController.createCase);
router.patch('/cases/:caseId/assign', handleClearCache, caseController.assignCase);
router.post('/cases/:caseId/comments', handleClearCache, caseController.addComment);
router.get('/cases/:caseId/comments', cacheMiddleware(30), caseController.getCaseComments);
router.patch('/cases/:caseId/resolve', handleClearCache, caseController.resolveCase);

// ==========================================
// AUDIT LOGS
// ==========================================
router.get('/audit-logs', cacheMiddleware(30), caseController.getAuditLogs);

// ==========================================
// DEAD LETTER QUEUE (DLQ)
// ==========================================
router.get('/dlq', operatorAdminOnly, cacheMiddleware(60), adminController.getDLQLogs);
router.post('/dlq/:id/retry', operatorAdminOnly, adminController.retryDLQJob);
router.delete('/dlq/:id', operatorAdminOnly, adminController.purgeDLQJob);

// ==========================================
// DSA PARTNER MODULE
// ==========================================

module.exports = router;
