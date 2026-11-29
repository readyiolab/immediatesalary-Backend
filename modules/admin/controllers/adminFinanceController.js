const {
  repaymentAdminService,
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

// ==========================================
// LEDGER BOOK (Phase 5)
// ==========================================

exports.getLedgerEntries = async (req, res) => {
  try {
    const filters = {
      page: req.query.page || 1,
      limit: req.query.limit || 50,
      startDate: req.query.startDate,
      endDate: req.query.endDate,
      entryType: req.query.entryType,
      accountName: req.query.accountName,
      search: req.query.search,
      userId: req.query.userId,
      loanId: req.query.loanId,
      amountMin: req.query.amountMin,
      amountMax: req.query.amountMax
    };
    const data = await ledgerService.getLedgerEntries(filters);
    return successResponse(res, 'Ledger entries fetched', data);
  } catch (err) {
    return serverError(res, err);
  }
};

exports.getFinancialSummary = async (req, res) => {
  try {
    const data = await ledgerService.getFinancialSummary(req.query.startDate, req.query.endDate);
    return successResponse(res, 'Financial summary fetched', data);
  } catch (err) {
    return serverError(res, err);
  }
};

exports.getAccountBreakdown = async (req, res) => {
  try {
    const data = await ledgerService.getAccountBreakdown(req.query.startDate, req.query.endDate);
    return successResponse(res, 'Account breakdown fetched', data);
  } catch (err) {
    return serverError(res, err);
  }
};

exports.getLoanLedger = async (req, res) => {
  try {
    const { loanId } = req.params;
    const data = await ledgerService.getLedgerEntries({ loanId, limit: 1000 });
    return successResponse(res, 'Loan ledger fetched', data);
  } catch (err) {
    return serverError(res, err);
  }
};

/** Read-only Loan Account view (disbursement / interest / SOA) — does not mutate loan state */
exports.getLoanAccountView = async (req, res) => {
  try {
    const { applicationId } = req.params;
    await assertStaffAppAccess(req, applicationId);
    const loanAccountViewService = require('../services/account-360/loanAccountViewService');
    const data = await loanAccountViewService.composeLoanAccountView(applicationId);
    return successResponse(res, 'Loan account view fetched', data);
  } catch (err) {
    return sendServiceError(res, err);
  }
};

exports.postLedgerAdjustment = async (req, res) => {
  try {
    const { transactionId, loanId, userId, entryType, postings, description } = req.body;
    const adminId = req.user.id; // Assuming req.user.id is the adminId

    // Super admin check could be added here or in middleware
    const result = await ledgerService.postBalancedEntry({
      transactionId: transactionId || `ADJ-${Date.now()}`,
      loanId,
      userId,
      entryType: entryType || 'ADMIN_ADJUSTMENT',
      postings,
      adminId,
      description
    });

    return successResponse(res, 'Manual adjustment posted', result);
  } catch (err) {
    return errorResponse(res, err.message);
  }
};

exports.exportLedgerCSV = async (req, res) => {
  try {
    const filters = {
      startDate: req.query.startDate,
      endDate: req.query.endDate,
      entryType: req.query.entryType,
      accountName: req.query.accountName,
      search: req.query.search
    };
    const data = await ledgerService.getExportData(filters);

    // Build CSV
    const headers = ['Date', 'Transaction ID', 'Customer', 'Mobile', 'Application #', 'Type', 'Account', 'Debit', 'Credit', 'Description'];
    const rows = data.map(row => [
      row.date, row.transaction_id, row.customer_name || '', row.customer_mobile || '',
      row.lead_id || row.loan_account_number || '', row.entry_type, row.account_name,
      row.debit || 0, row.credit || 0, row.description || ''
    ].map(v => `"${String(v).replace(/"/g, '""')}"`).join(','));

    const csv = [headers.join(','), ...rows].join('\n');

    res.set({
      'Content-Type': 'text/csv',
      'Content-Disposition': `attachment; filename="ledger_export_${new Date().toISOString().split('T')[0]}.csv"`
    });
    return res.send(csv);
  } catch (err) {
    return serverError(res, err);
  }
};

// ==========================================
// REPAYMENTS MANAGEMENT
// ==========================================
exports.getAllRepayments = async (req, res) => {
  try {
    const result = await repaymentAdminService.getAllRepayments(req.query);
    return successResponse(res, 'Repayments fetched', result);
  } catch (error) {
    return serverError(res, error);
  }
};

exports.exportMIS = async (req, res) => {
  try {
    if (!canDownloadMis(req.user)) {
      return errorResponse(res, 'Your role cannot download MIS.', 403);
    }
    const category = req.query.category || 'all';
    const adminMisExportService = require('../services/mis/misExportService');
    const { csv, filename } = await adminMisExportService.exportMisCsv(category);
    res.header('Content-Type', 'text/csv');
    res.attachment(filename);
    return res.send(csv);
  } catch (error) {
    console.error('MIS Export Error', error);
    return serverError(res, error);
  }
};

// ==========================================
// SUPER ADMIN OVERRIDES
// ==========================================

exports.updateSalaryDate = async (req, res) => {
  try {
    const { userId } = req.params;
    const { nextSalaryDate } = req.body;
    const adminId = req.user.id;

    const result = await repaymentAdminService.updateSalaryDate(userId, nextSalaryDate, adminId);
    return successResponse(res, 'Salary date updated successfully', result);
  } catch (error) {
    if (error.message.includes('not found')) {
      return errorResponse(res, error.message, 404);
    }
    return serverError(res, error);
  }
};

exports.updateRepaymentDueDate = async (req, res) => {
  try {
    const { repaymentId } = req.params;
    const { dueDate } = req.body;
    const adminId = req.user.id;

    const result = await repaymentAdminService.updateRepaymentDueDate(repaymentId, dueDate, adminId);
    return successResponse(res, 'Repayment due date updated successfully', result);
  } catch (error) {
    if (error.message.includes('not found')) {
      return errorResponse(res, error.message, 404);
    }
    return serverError(res, error);
  }
};

exports.overrideRepaymentStatus = async (req, res) => {
  try {
    const { repaymentId } = req.params;
    const { status } = req.body;
    const adminId = req.user.id;

    const result = await repaymentAdminService.overrideRepaymentStatus(repaymentId, status, adminId);
    return successResponse(res, 'Repayment status overridden successfully', result);
  } catch (error) {
    if (error.message.includes('not found')) {
      return errorResponse(res, error.message, 404);
    }
    return serverError(res, error);
  }
};
