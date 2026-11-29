/**
 * Checks that the Loan Book, the Payments Ledger and Collection Efficiency
 * describe the same receipts.
 */
const { getPortfolio } = require('./loanPortfolioService');
const { round2 } = require('./paymentCalculation');
const { paymentMonthCollections } = require('./collectionEfficiencyCalculation');
const { DATA_CHECK_OK, DATA_CHECK_ERROR } = require('../config/loanBookConstants');

function badRequest(message) {
  const err = new Error(message);
  err.statusCode = 400;
  return err;
}

function reconcilePortfolio(portfolio, asOnDate) {
  const receivedByLoan = new Map();
  for (const payment of portfolio.payments) {
    const id = Number(payment.loanId);
    receivedByLoan.set(id, round2((receivedByLoan.get(id) || 0) + Number(payment.amountReceived || 0)));
  }

  const loans = [];
  for (const loan of portfolio.loans) {
    const ledger = receivedByLoan.get(Number(loan.loanId)) || 0;
    const book = round2(loan.totalReceived);
    const difference = round2(book - ledger);
    if (difference !== 0) {
      loans.push({
        loanId: loan.loanId,
        loanAccount: loan.loanAccount,
        loanBookReceived: book,
        paymentsLedgerReceived: ledger,
        difference,
      });
    }
  }

  const loanBookTotalReceived = round2(portfolio.loans.reduce((acc, loan) => acc + Number(loan.totalReceived || 0), 0));
  const paymentsLedgerTotalReceived = round2(portfolio.payments.reduce((acc, payment) => acc + Number(payment.amountReceived || 0), 0));
  const difference = round2(loanBookTotalReceived - paymentsLedgerTotalReceived);

  const paymentChecks = paymentMonthCollections(portfolio.payments)
    .filter((row) => row.checkStatus !== DATA_CHECK_OK)
    .map((row) => ({ section: 'paymentMonth', month: row.month, check: row.check }));

  const ok = difference === 0 && loans.length === 0 && paymentChecks.length === 0;
  return {
    asOnDate,
    loanBookTotalReceived,
    paymentsLedgerTotalReceived,
    difference,
    status: ok ? DATA_CHECK_OK : DATA_CHECK_ERROR,
    loans,
    collectionEfficiencyChecks: paymentChecks,
  };
}

async function getReconciliation(asOnDate) {
  if (!asOnDate) throw badRequest('asOnDate is required');
  const portfolio = await getPortfolio(asOnDate, {});
  return reconcilePortfolio(portfolio, asOnDate);
}

module.exports = { getReconciliation, reconcilePortfolio };
