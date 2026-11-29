const db = require('../../../config/database');
const TABLES = require('../../../config/tables');
const { LOAN_BOOK_APPLICATION_STATUSES_SQL } = require('../config/loanBookConstants');

function positiveOrNull(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function contractAmountFromFeeBreakdown(feeBreakdown) {
  if (!feeBreakdown) return null;
  try {
    const parsed = typeof feeBreakdown === 'string' ? JSON.parse(feeBreakdown) : feeBreakdown;
    return positiveOrNull(parsed?._calculated?.total_repayment);
  } catch (_) {
    return null;
  }
}

/**
 * Stores the Loan Book fields that must not drift after disbursal:
 * loan_cycle (customer's Nth disbursed loan) and contract_repayment_amount
 * (original repayment due, before prepayment rewrites the live totals).
 * Only fills columns that are still NULL.
 */
async function snapshotLoanBookFields(applicationId) {
  const loan = await db.query(
    `SELECT id, user_id, disbursed_at, loan_cycle, contract_repayment_amount,
            fee_breakdown, total_repayment_amount
     FROM ${TABLES.LOAN_APPLICATIONS} WHERE id = ?`,
    [applicationId]
  );
  if (!loan || !loan.disbursed_at) return null;

  const updates = {};

  if (loan.loan_cycle == null) {
    const prior = await db.query(
      `SELECT COUNT(*) AS cnt FROM ${TABLES.LOAN_APPLICATIONS}
       WHERE user_id = ? AND id <> ? AND disbursed_at IS NOT NULL
         AND application_status IN (${LOAN_BOOK_APPLICATION_STATUSES_SQL})
         AND (disbursed_at < ? OR (disbursed_at = ? AND id < ?))`,
      [loan.user_id, loan.id, loan.disbursed_at, loan.disbursed_at, loan.id]
    );
    updates.loan_cycle = Number(prior?.cnt || 0) + 1;
  }

  if (loan.contract_repayment_amount == null) {
    let amount = contractAmountFromFeeBreakdown(loan.fee_breakdown) || positiveOrNull(loan.total_repayment_amount);
    if (!amount) {
      const schedule = await db.query(
        `SELECT SUM(amount) AS total FROM ${TABLES.REPAYMENTS} WHERE loan_application_id = ?`,
        [loan.id]
      );
      amount = positiveOrNull(schedule?.total);
    }
    if (amount) updates.contract_repayment_amount = amount;
  }

  if (Object.keys(updates).length === 0) return null;
  await db.update(TABLES.LOAN_APPLICATIONS, updates, 'id = ?', [loan.id]);
  return updates;
}

module.exports = { snapshotLoanBookFields };
