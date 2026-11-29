/**
 * Payments Ledger MIS. Classification always sees every receipt of a loan;
 * date and type filters are applied to the rows afterwards.
 */
const { getPortfolio } = require('./loanPortfolioService');
const { summarizePayments, monthlyPayments } = require('./paymentCalculation');

function badRequest(message) {
  const err = new Error(message);
  err.statusCode = 400;
  return err;
}

function sameText(a, b) {
  return String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
}

/** Loan-level filters safe to push into SQL. Payment-level filters stay in JS. */
function loanScope(filters) {
  return {
    loanId: filters.loanId,
    cmId: filters.cmId,
    loanAccount: filters.loanAccount,
  };
}

function matchesPaymentFilters(payment, filters) {
  if (filters.fromDate && (!payment.paymentDate || payment.paymentDate < filters.fromDate)) return false;
  if (filters.toDate && (!payment.paymentDate || payment.paymentDate > filters.toDate)) return false;
  if (filters.paymentDate && payment.paymentDate !== filters.paymentDate) return false;
  if (filters.loanAccount && !sameText(payment.loanAccount, filters.loanAccount)) return false;
  if (filters.cmId && !sameText(payment.cmId, filters.cmId)) return false;
  if (filters.customerName && !String(payment.customerName || '').toLowerCase().includes(String(filters.customerName).trim().toLowerCase())) {
    return false;
  }
  if (filters.paymentType && !sameText(payment.paymentType, filters.paymentType)) return false;
  if (filters.paymentMonth && payment.paymentMonth !== filters.paymentMonth) return false;
  if (filters.timingVsDue && !sameText(payment.timingVsDue, filters.timingVsDue)) return false;
  if (filters.utrRefNo && !sameText(payment.utrRefNo, filters.utrRefNo)) return false;
  return true;
}

function sortPayments(rows) {
  return rows.sort((a, b) => {
    const da = a.paymentDate || '';
    const db = b.paymentDate || '';
    if (da !== db) return da < db ? -1 : 1;
    return Number(a.ledgerId) - Number(b.ledgerId);
  });
}

async function getPaymentRows(asOnDate, filters = {}) {
  if (!asOnDate) throw badRequest('asOnDate is required');
  const portfolio = await getPortfolio(asOnDate, loanScope(filters));
  const source = filters.includeInvalid
    ? [...portfolio.payments, ...portfolio.excludedPayments]
    : portfolio.payments;
  return sortPayments(source.filter((payment) => matchesPaymentFilters(payment, filters)));
}

async function getPaymentsLedger(asOnDate, filters = {}, { page = 1, limit = 50 } = {}) {
  const rows = await getPaymentRows(asOnDate, filters);
  const safeLimit = Math.max(1, Number(limit) || 50);
  const safePage = Math.max(1, Number(page) || 1);
  const start = (safePage - 1) * safeLimit;
  return {
    rows: rows.slice(start, start + safeLimit),
    meta: {
      asOnDate,
      total: rows.length,
      page: safePage,
      limit: safeLimit,
      totalPages: Math.ceil(rows.length / safeLimit),
    },
  };
}

async function getSummary(asOnDate, filters = {}) {
  const rows = await getPaymentRows(asOnDate, filters);
  return { asOnDate, ...summarizePayments(rows) };
}

async function getMonthly(asOnDate, filters = {}, period = {}) {
  const rows = await getPaymentRows(asOnDate, filters);
  return monthlyPayments(rows).filter((row) => {
    if (period.fromMonth && row.month < period.fromMonth) return false;
    if (period.toMonth && row.month > period.toMonth) return false;
    return true;
  });
}

module.exports = {
  getPaymentRows,
  getPaymentsLedger,
  getSummary,
  getMonthly,
};
