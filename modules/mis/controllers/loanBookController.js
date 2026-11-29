const moment = require('moment');
const loanBookService = require('../services/loanBookService');
const loanBookExportService = require('../services/loanBookExportService');
const { successResponse, errorResponse, serverError } = require('../../../utils/common/helpers');

const IST_OFFSET_MINUTES = 330;

/** Today's date in IST. Used only as the API default; the engine always gets an explicit date. */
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

function readFilters(req) {
  const q = req.query;
  return {
    fromDate: pick(q, 'from_date', 'fromDate'),
    toDate: pick(q, 'to_date', 'toDate'),
    cmId: pick(q, 'cm_id', 'cmId'),
    loanAccount: pick(q, 'loan_account', 'loanAccount'),
    loanType: pick(q, 'loan_type', 'loanType'),
    leadSource: pick(q, 'lead_source', 'leadSource'),
    state: pick(q, 'state'),
    city: pick(q, 'city'),
    loanCycle: pick(q, 'loan_cycle', 'loanCycle'),
    status: pick(q, 'status'),
    closureType: pick(q, 'closure_type', 'closureType'),
    dpdBucket: pick(q, 'dpd_bucket', 'dpdBucket'),
    disbMonth: pick(q, 'disb_month', 'disbMonth'),
    dueMonth: pick(q, 'due_month', 'dueMonth'),
  };
}

function handleError(res, error) {
  if (error.statusCode === 400 || error.statusCode === 403 || error.statusCode === 404) {
    return errorResponse(res, error.message, error.statusCode);
  }
  return serverError(res, error);
}

exports.getLoanBook = async (req, res) => {
  try {
    const result = await loanBookService.getLoanBook(readAsOnDate(req), readFilters(req), {
      page: pick(req.query, 'page') || 1,
      limit: pick(req.query, 'limit') || 50,
    });
    return successResponse(res, 'Loan Book retrieved', result);
  } catch (error) {
    return handleError(res, error);
  }
};

exports.getSummary = async (req, res) => {
  try {
    const data = await loanBookService.getSummary(readAsOnDate(req), readFilters(req));
    return successResponse(res, 'Loan Book summary retrieved', data);
  } catch (error) {
    return handleError(res, error);
  }
};

exports.getDpdSummary = async (req, res) => {
  try {
    const asOnDate = readAsOnDate(req);
    const buckets = await loanBookService.getDpdSummary(asOnDate, readFilters(req));
    return successResponse(res, 'Loan Book DPD summary retrieved', buckets);
  } catch (error) {
    return handleError(res, error);
  }
};

exports.getMonthly = async (req, res) => {
  try {
    const q = req.query;
    const filters = readFilters(req);
    const period = {
      year: pick(q, 'year'),
      month: pick(q, 'month'),
      fromMonth: filters.fromDate ? filters.fromDate.slice(0, 7) : undefined,
      toMonth: filters.toDate ? filters.toDate.slice(0, 7) : undefined,
    };
    // from_date / to_date narrow the reported months here, not the disbursal window.
    const months = await loanBookService.getMonthly(
      readAsOnDate(req),
      { ...filters, fromDate: undefined, toDate: undefined },
      period
    );
    return successResponse(res, 'Monthly Loan Book MIS retrieved', months);
  } catch (error) {
    return handleError(res, error);
  }
};

exports.getLoanBookDetail = async (req, res) => {
  try {
    const data = await loanBookService.getLoanBookDetail(req.params.loanId, readAsOnDate(req));
    return successResponse(res, 'Loan Book record retrieved', data);
  } catch (error) {
    return handleError(res, error);
  }
};

exports.exportLoanBook = async (req, res) => {
  try {
    const format = pick(req.query, 'format') === 'csv' ? 'csv' : 'xlsx';
    const result = await loanBookExportService.exportLoanBook(readAsOnDate(req), readFilters(req), format);
    res.setHeader('Content-Type', result.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${result.fileName}"`);
    res.setHeader('X-Row-Count', String(result.rowCount));
    res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, X-Row-Count');
    return res.send(result.body);
  } catch (error) {
    return handleError(res, error);
  }
};

exports.setLenderLoanNumber = async (req, res) => {
  try {
    const data = await loanBookService.setLenderLoanNumber(
      req.params.loanId,
      req.body?.lenderLoanNumber ?? null,
      req.admin?.id || req.user?.id || null
    );
    return successResponse(res, 'Lender loan number updated', data);
  } catch (error) {
    return handleError(res, error);
  }
};

exports.setLenderLoanNumbersBulk = async (req, res) => {
  try {
    const data = await loanBookService.setLenderLoanNumbersBulk(
      req.body?.items,
      req.admin?.id || req.user?.id || null
    );
    return successResponse(res, 'Lender loan numbers updated', data);
  } catch (error) {
    return handleError(res, error);
  }
};

exports._internal = { defaultAsOnDate, readFilters };
