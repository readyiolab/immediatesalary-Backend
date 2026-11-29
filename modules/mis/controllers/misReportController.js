const moment = require('moment');
const paymentsLedgerService = require('../services/paymentsLedgerService');
const collectionEfficiencyService = require('../services/collectionEfficiencyService');
const { getReconciliation } = require('../services/misReconciliationService');
const misExportService = require('../services/misExportService');
const { getCollectionDashboard } = require('../services/collectionDashboardService');
const { successResponse, errorResponse, serverError } = require('../../../utils/common/helpers');

const IST_OFFSET_MINUTES = 330;

function defaultAsOnDate() {
  return moment().utcOffset(IST_OFFSET_MINUTES).format('YYYY-MM-DD');
}

function pick(q, ...keys) {
  for (const k of keys) {
    if (q[k] !== undefined && q[k] !== null && String(q[k]).trim() !== '') return String(q[k]).trim();
  }
  return undefined;
}

function readAsOnDate(req) {
  return pick(req.query, 'as_on_date', 'asOnDate') || defaultAsOnDate();
}

function readPaymentFilters(req) {
  const q = req.query;
  const include = pick(q, 'include_invalid', 'includeInvalid');
  return {
    fromDate: pick(q, 'from_date', 'fromDate'),
    toDate: pick(q, 'to_date', 'toDate'),
    paymentDate: pick(q, 'payment_date', 'paymentDate'),
    loanAccount: pick(q, 'loan_account', 'loanAccount'),
    cmId: pick(q, 'cm_id', 'cmId'),
    customerName: pick(q, 'customer_name', 'customerName'),
    paymentType: pick(q, 'payment_type', 'paymentType'),
    paymentMonth: pick(q, 'payment_month', 'paymentMonth'),
    timingVsDue: pick(q, 'timing_vs_due', 'timingVsDue'),
    utrRefNo: pick(q, 'utr_ref_no', 'utrRefNo'),
    includeInvalid: include === '1' || String(include || '').toLowerCase() === 'true',
  };
}

function readDashboardFilters(req, exportAll = false) {
  const q = req.query;
  const numOrNull = (...keys) => {
    const value = pick(q, ...keys);
    return value === undefined ? undefined : Number(value);
  };
  return {
    preset: pick(q, 'preset'),
    fromDate: pick(q, 'from_date', 'fromDate'),
    toDate: pick(q, 'to_date', 'toDate'),
    status: pick(q, 'status'),
    search: pick(q, 'search'),
    loanType: pick(q, 'loan_type', 'loanType'),
    tenureBand: pick(q, 'tenure_band', 'tenureBand'),
    state: pick(q, 'state'),
    agentId: numOrNull('agent_id', 'agentId'),
    dpdBucket: pick(q, 'dpd_bucket', 'dpdBucket'),
    paymentMode: pick(q, 'payment_mode', 'paymentMode'),
    timing: pick(q, 'timing'),
    grain: pick(q, 'grain'),
    horizonDays: numOrNull('horizon_days', 'horizonDays'),
    outstandingMin: numOrNull('outstanding_min', 'outstandingMin'),
    outstandingMax: numOrNull('outstanding_max', 'outstandingMax'),
    overdueMin: numOrNull('overdue_min', 'overdueMin'),
    overdueMax: numOrNull('overdue_max', 'overdueMax'),
    sort: pick(q, 'sort'),
    sortDir: pick(q, 'sort_dir', 'sortDir'),
    page: numOrNull('page') || 1,
    pageSize: numOrNull('page_size', 'pageSize') || 25,
    exportAll,
  };
}

function readCeRange(req) {
  const q = req.query;
  return {
    fromDueMonth: pick(q, 'from_due_month', 'fromDueMonth'),
    toDueMonth: pick(q, 'to_due_month', 'toDueMonth'),
    fromDisbMonth: pick(q, 'from_disb_month', 'fromDisbMonth'),
    toDisbMonth: pick(q, 'to_disb_month', 'toDisbMonth'),
    fromPaymentMonth: pick(q, 'from_payment_month', 'fromPaymentMonth'),
    toPaymentMonth: pick(q, 'to_payment_month', 'toPaymentMonth'),
    loanType: pick(q, 'loan_type', 'loanType'),
    cibilBand: pick(q, 'cibil_band', 'cibilBand'),
    ticketBand: pick(q, 'ticket_band', 'ticketBand'),
    state: pick(q, 'state'),
    loanAccount: pick(q, 'loan_account', 'loanAccount'),
    cmId: pick(q, 'cm_id', 'cmId'),
  };
}

function handleError(res, error) {
  if (error.statusCode === 400 || error.statusCode === 403 || error.statusCode === 404) {
    return errorResponse(res, error.message, error.statusCode);
  }
  return serverError(res, error);
}

function sendExport(res, result) {
  res.setHeader('Content-Type', result.contentType);
  res.setHeader('Content-Disposition', `attachment; filename="${result.fileName}"`);
  res.setHeader('X-Row-Count', String(result.rowCount));
  res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, X-Row-Count');
  return res.send(result.body);
}

exports.getPaymentsLedger = async (req, res) => {
  try {
    const data = await paymentsLedgerService.getPaymentsLedger(readAsOnDate(req), readPaymentFilters(req), {
      page: pick(req.query, 'page') || 1,
      limit: pick(req.query, 'limit') || 50,
    });
    return successResponse(res, 'Payments Ledger retrieved', data);
  } catch (error) {
    return handleError(res, error);
  }
};

exports.getPaymentsSummary = async (req, res) => {
  try {
    const data = await paymentsLedgerService.getSummary(readAsOnDate(req), readPaymentFilters(req));
    return successResponse(res, 'Payments Ledger summary retrieved', data);
  } catch (error) {
    return handleError(res, error);
  }
};

exports.getPaymentsMonthly = async (req, res) => {
  try {
    const filters = readPaymentFilters(req);
    const data = await paymentsLedgerService.getMonthly(readAsOnDate(req), filters, {
      fromMonth: filters.fromDate ? filters.fromDate.slice(0, 7) : undefined,
      toMonth: filters.toDate ? filters.toDate.slice(0, 7) : undefined,
    });
    return successResponse(res, 'Payments Ledger monthly MIS retrieved', data);
  } catch (error) {
    return handleError(res, error);
  }
};

exports.exportPaymentsLedger = async (req, res) => {
  try {
    const format = pick(req.query, 'format') === 'csv' ? 'csv' : 'xlsx';
    const result = await misExportService.exportPaymentsLedger(readAsOnDate(req), readPaymentFilters(req), format);
    return sendExport(res, result);
  } catch (error) {
    return handleError(res, error);
  }
};

exports.getCollectionEfficiency = async (req, res) => {
  try {
    const data = await collectionEfficiencyService.getCollectionEfficiency(readAsOnDate(req), readCeRange(req));
    return successResponse(res, 'Collection Efficiency retrieved', data);
  } catch (error) {
    return handleError(res, error);
  }
};

exports.getDueDateEfficiency = async (req, res) => {
  try {
    const data = await collectionEfficiencyService.getDueDate(readAsOnDate(req), readCeRange(req));
    return successResponse(res, 'Due-date collection efficiency retrieved', data);
  } catch (error) {
    return handleError(res, error);
  }
};

exports.getCohort = async (req, res) => {
  try {
    const data = await collectionEfficiencyService.getCohort(readAsOnDate(req), readCeRange(req));
    return successResponse(res, 'Disbursal cohort retrieved', data);
  } catch (error) {
    return handleError(res, error);
  }
};

exports.getAgeing = async (req, res) => {
  try {
    const data = await collectionEfficiencyService.getAgeing(readAsOnDate(req), readCeRange(req));
    return successResponse(res, 'Overdue ageing retrieved', data);
  } catch (error) {
    return handleError(res, error);
  }
};

exports.getPaymentMonth = async (req, res) => {
  try {
    const data = await collectionEfficiencyService.getPaymentMonth(readAsOnDate(req), readCeRange(req));
    return successResponse(res, 'Payment-month collections retrieved', data);
  } catch (error) {
    return handleError(res, error);
  }
};

exports.getCollectionDashboard = async (req, res) => {
  try {
    const data = await getCollectionDashboard(readAsOnDate(req), readDashboardFilters(req));
    return successResponse(res, 'Collection dashboard retrieved', data);
  } catch (error) {
    return handleError(res, error);
  }
};

exports.exportCollectionDashboard = async (req, res) => {
  try {
    const result = await misExportService.exportCollectionDashboard(readAsOnDate(req), readDashboardFilters(req, true));
    return sendExport(res, result);
  } catch (error) {
    return handleError(res, error);
  }
};

exports.exportCollectionEfficiency = async (req, res) => {
  try {
    const format = pick(req.query, 'format') === 'csv' ? 'csv' : 'xlsx';
    const result = await misExportService.exportCollectionEfficiency(readAsOnDate(req), readCeRange(req), format);
    return sendExport(res, result);
  } catch (error) {
    return handleError(res, error);
  }
};

exports.getReconciliation = async (req, res) => {
  try {
    const data = await getReconciliation(readAsOnDate(req));
    return successResponse(res, 'MIS reconciliation retrieved', data);
  } catch (error) {
    return handleError(res, error);
  }
};

exports.exportCombined = async (req, res) => {
  try {
    const result = await misExportService.exportCombined(readAsOnDate(req), readCeRange(req));
    return sendExport(res, result);
  } catch (error) {
    return handleError(res, error);
  }
};
