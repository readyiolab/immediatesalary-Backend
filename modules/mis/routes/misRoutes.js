/**
 * Loan Book MIS routes — mounted at /api/v1/admin/mis
 */
const express = require('express');
const router = express.Router();
const loanBookController = require('../controllers/loanBookController');
const misReportController = require('../controllers/misReportController');
const { verifyAdminToken } = require('../../../middleware/authMiddleware');
const { adminLimiter } = require('../../../middleware/rateLimiter');
const { cacheMiddleware } = require('../../../middleware/cacheMiddleware');
const { canDownloadMis } = require('../../../utils/identity/staffPii');
const { resolveAdminRoleCode } = require('../../collection/utils/settlementAuth');
const { permissionService } = require('../../admin/services/roles/permissionService');
const v = require('../validators/misValidators');

const LENDER_NUMBER_EDITOR_ROLES = new Set(['super_admin', 'operations_manager']);

function requireRole(allowed, message) {
  return async (req, res, next) => {
    try {
      const roleCode = await resolveAdminRoleCode(req.admin?.id, req.admin?.role);
      if (!allowed(roleCode)) return res.status(403).json({ status: 0, message });
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

async function requireMisAccess(req, res, next) {
  try {
    const roleCode = await resolveAdminRoleCode(req.admin?.id, req.admin?.role);
    if (canDownloadMis({ role: roleCode })) return next();
    if (req.admin?.id) {
      const { permissions } = await permissionService.getEffectivePermissionsForAdmin(req.admin.id);
      const granted = (permissions || []).some(
        (row) => row.permission_code === 'admin.reports' && Number(row.can_view) === 1
      );
      if (granted) return next();
    }
    return res.status(403).json({ status: 0, message: 'Your role cannot access the Loan Book MIS' });
  } catch (err) {
    return next(err);
  }
}
const requireLenderNumberEditor = requireRole(
  (role) => LENDER_NUMBER_EDITOR_ROLES.has(role),
  'Only Operations Manager or Super Admin can edit lender loan numbers'
);

router.use(verifyAdminToken);
router.use(adminLimiter);
router.use(requireMisAccess);

router.get('/loan-book', v.listValidators, cacheMiddleware(60), loanBookController.getLoanBook);
router.get('/loan-book/summary', v.filterValidators, cacheMiddleware(60), loanBookController.getSummary);
router.get('/loan-book/dpd-summary', v.filterValidators, cacheMiddleware(60), loanBookController.getDpdSummary);
router.get('/loan-book/monthly', v.monthlyValidators, cacheMiddleware(60), loanBookController.getMonthly);
router.get('/loan-book/export', v.exportValidators, loanBookController.exportLoanBook);
router.get('/loan-book/:loanId', v.detailValidators, cacheMiddleware(60), loanBookController.getLoanBookDetail);

router.get('/payments-ledger', v.paymentsLedgerValidators, cacheMiddleware(60), misReportController.getPaymentsLedger);
router.get('/payments-ledger/summary', v.paymentsLedgerFilterValidators, cacheMiddleware(60), misReportController.getPaymentsSummary);
router.get('/payments-ledger/monthly', v.paymentsLedgerFilterValidators, cacheMiddleware(60), misReportController.getPaymentsMonthly);
router.get('/payments-ledger/export', v.paymentsExportValidators, misReportController.exportPaymentsLedger);

router.get('/collection-efficiency/dashboard', v.dashboardValidators, cacheMiddleware(60), misReportController.getCollectionDashboard);
router.get('/collection-efficiency/dashboard/export', v.dashboardExportValidators, misReportController.exportCollectionDashboard);
router.get('/collection-efficiency', v.collectionEfficiencyValidators, cacheMiddleware(60), misReportController.getCollectionEfficiency);
router.get('/collection-efficiency/due-date', v.collectionEfficiencyValidators, cacheMiddleware(60), misReportController.getDueDateEfficiency);
router.get('/collection-efficiency/cohort', v.collectionEfficiencyValidators, cacheMiddleware(60), misReportController.getCohort);
router.get('/collection-efficiency/ageing', v.asOnValidators, cacheMiddleware(60), misReportController.getAgeing);
router.get('/collection-efficiency/payment-month', v.collectionEfficiencyValidators, cacheMiddleware(60), misReportController.getPaymentMonth);
router.get('/collection-efficiency/export', v.collectionEfficiencyExportValidators, misReportController.exportCollectionEfficiency);

router.get('/reconciliation', v.asOnValidators, cacheMiddleware(60), misReportController.getReconciliation);
router.get('/export', v.collectionEfficiencyValidators, misReportController.exportCombined);

router.patch(
  '/loans/:loanId/lender-loan-number',
  requireLenderNumberEditor,
  v.lenderLoanNumberValidators,
  loanBookController.setLenderLoanNumber
);
router.post(
  '/loans/lender-loan-numbers/bulk',
  requireLenderNumberEditor,
  v.lenderLoanNumberBulkValidators,
  loanBookController.setLenderLoanNumbersBulk
);

module.exports = router;
module.exports._internal = { requireRole, LENDER_NUMBER_EDITOR_ROLES };
