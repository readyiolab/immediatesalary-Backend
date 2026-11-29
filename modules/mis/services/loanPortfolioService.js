/**
 * Shared portfolio: one loan query + one receipt query, then the single
 * calculation used by the Loan Book, the Payments Ledger and Collection Efficiency.
 */
const loanBookQuery = require('./loanBookQuery');
const { computeLoanBookRow } = require('./loanBookCalculation');
const {
  aggregateReceipts,
  classifyLoanPayments,
  applyPaymentValidation,
  referenceCountsOf,
} = require('./paymentCalculation');

const PORTFOLIO_TTL_MS = 60 * 1000;
const portfolioCache = new Map();
const portfolioInflight = new Map();

function badRequest(message) {
  const err = new Error(message);
  err.statusCode = 400;
  return err;
}

/** Only filters that change the SQL. Status, DPD and loan type are applied later. */
function portfolioKey(asOnDate, filters) {
  const scope = [
    filters.loanId || '',
    filters.loanAccount || '',
    filters.cmId || '',
    filters.state || '',
    filters.city || '',
    filters.fromDate || '',
    filters.toDate || '',
    filters.disbMonth || '',
  ];
  return `${asOnDate}|${scope.join('|')}`;
}

function clearPortfolioCache() {
  portfolioCache.clear();
  portfolioInflight.clear();
}

function groupLines(lines) {
  const byLoan = new Map();
  for (const line of lines) {
    const id = Number(line.loanId);
    if (!byLoan.has(id)) byLoan.set(id, []);
    byLoan.get(id).push(line);
  }
  return byLoan;
}

/**
 * @returns {{ asOnDate, loans, payments, excludedPayments }}
 * `payments` are the valid receipts. `excludedPayments` failed the status rule
 * and do not count toward totals. Both carry data-check results.
 */
async function buildPortfolio(asOnDate, filters) {
  const [rawLoans, rawLines] = await Promise.all([
    loanBookQuery.fetchLoanRows(asOnDate, filters),
    loanBookQuery.fetchReceiptLines(asOnDate, filters),
  ]);
  const linesByLoan = groupLines(rawLines);

  const loans = rawLoans.map((raw) => {
    const lines = linesByLoan.get(Number(raw.loanId)) || [];
    const totals = aggregateReceipts(lines, raw.repaymentDueDate);
    return computeLoanBookRow({ ...raw, ...totals }, asOnDate);
  });

  const payments = [];
  const excluded = [];
  for (const loan of loans) {
    const classified = classifyLoanPayments(loan, linesByLoan.get(Number(loan.loanId)) || []);
    for (const payment of classified.payments) {
      // Non-positive amounts stay visible as excluded rows. They do not count
      // toward Loan Book totals, so the two reports still reconcile.
      if (Number(payment.amountReceived) > 0) payments.push(payment);
      else excluded.push(payment);
    }
    excluded.push(...classified.excluded);
  }

  const counts = referenceCountsOf([...payments, ...excluded]);
  return {
    asOnDate,
    loans,
    payments: applyPaymentValidation(payments, counts),
    excludedPayments: applyPaymentValidation(excluded, counts),
  };
}

/**
 * One in-flight load per as-on date and SQL filter set, then reused for 60 seconds.
 * Each caller gets its own copy so later row numbering cannot change the cached book.
 */
async function getPortfolio(asOnDate, filters = {}) {
  if (!asOnDate) throw badRequest('asOnDate is required');
  const key = portfolioKey(asOnDate, filters);
  const hit = portfolioCache.get(key);
  if (hit && Date.now() - hit.at < PORTFOLIO_TTL_MS) return structuredClone(hit.value);

  let pending = portfolioInflight.get(key);
  if (!pending) {
    pending = buildPortfolio(asOnDate, filters)
      .then((value) => {
        portfolioCache.set(key, { at: Date.now(), value });
        portfolioInflight.delete(key);
        return value;
      })
      .catch((err) => {
        portfolioInflight.delete(key);
        throw err;
      });
    portfolioInflight.set(key, pending);
  }
  return structuredClone(await pending);
}

module.exports = { getPortfolio, clearPortfolioCache };
