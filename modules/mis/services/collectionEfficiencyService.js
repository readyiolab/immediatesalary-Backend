/**
 * Collection Efficiency MIS. The eight matured sections come from one portfolio load.
 * The payment-month route stays on receipt timing and is not part of the sheet.
 */
const { getPortfolio } = require('./loanPortfolioService');
const {
  buildMaturedReport,
  applyCeFilters,
  paymentMonthCollections,
  filterMonths,
  emptyPaymentMonth,
  CIBIL_BANDS,
  TICKET_BANDS,
} = require('./collectionEfficiencyCalculation');

function badRequest(message) {
  const err = new Error(message);
  err.statusCode = 400;
  return err;
}

async function load(asOnDate) {
  if (!asOnDate) throw badRequest('asOnDate is required');
  return getPortfolio(asOnDate, {});
}

function stateOptions(loans) {
  return [...new Set(loans.map((loan) => String(loan.state || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
}

function buildReport(loans, asOnDate, filters = {}) {
  const filtered = applyCeFilters(loans, filters);
  return {
    asOnDate,
    options: {
      states: stateOptions(loans),
      cibilBands: CIBIL_BANDS,
      ticketBands: TICKET_BANDS,
    },
    ...buildMaturedReport(filtered, asOnDate),
  };
}

async function getCollectionEfficiency(asOnDate, filters = {}) {
  const portfolio = await load(asOnDate);
  return buildReport(portfolio.loans, asOnDate, filters);
}

async function getDueDate(asOnDate, filters = {}) {
  const report = await getCollectionEfficiency(asOnDate, filters);
  return { asOnDate, ...report.byDueMonth };
}

async function getCohort(asOnDate, filters = {}) {
  const report = await getCollectionEfficiency(asOnDate, filters);
  return { asOnDate, ...report.byDisbMonth };
}

async function getAgeing(asOnDate, filters = {}) {
  const report = await getCollectionEfficiency(asOnDate, filters);
  return { asOnDate, ...report.dpd };
}

async function getPaymentMonth(asOnDate, range = {}) {
  const portfolio = await load(asOnDate);
  return {
    asOnDate,
    rows: filterMonths(paymentMonthCollections(portfolio.payments), range.fromPaymentMonth, range.toPaymentMonth, emptyPaymentMonth),
  };
}

module.exports = {
  getCollectionEfficiency,
  getDueDate,
  getCohort,
  getAgeing,
  getPaymentMonth,
  buildReport,
};
