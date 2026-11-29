/**
 * Admin-recorded part payments against a loan account.
 */
const db = require('../../../../config/database');
const TABLES = require('../../../../config/tables');
const { getDbTimestamp } = require('../../../../utils/common/helpers');
const ledgerService = require('../../../../services/finance/ledgerService');
const loanClosureService = require('../closure/loanClosureService');
const { publicLoanRef } = require('../../../../utils/identity/customerIdentity');

const num = (v) => {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : 0;
};

/**
 * Cash already received against this instalment but not enough to mark it paid.
 * tbl_part_payments is loan-level (no repayment_id). Unallocated remainder
 * applies only to the earliest open EMI.
 */
async function getPartialCreditForRepayment(repayment) {
  const loanApplicationId = repayment?.loan_application_id;
  const repaymentId = repayment?.id;
  if (!loanApplicationId || !repaymentId) return 0;

  // db.query returns the first row object (not an array)
  const row = await db.query(
    `SELECT CASE
       WHEN (
         SELECT r2.id
         FROM ${TABLES.REPAYMENTS} r2
         WHERE r2.loan_application_id = ?
           AND r2.status IN ('pending', 'overdue', 'under_review')
         ORDER BY r2.due_date ASC, r2.id ASC
         LIMIT 1
       ) = ?
       THEN (
         SELECT COALESCE(SUM(GREATEST(pp.amount - COALESCE(pp.allocated_amount, 0), 0)), 0)
         FROM tbl_part_payments pp
         WHERE pp.loan_application_id = ?
           AND pp.status <> 'reversed'
       )
       ELSE 0
     END AS paid_so_far`,
    [loanApplicationId, repaymentId, loanApplicationId]
  );
  return Math.round(num(row?.paid_so_far) * 100) / 100;
}

async function getPartPayments(loanApplicationId) {
  return db.queryAll(
    `SELECT pp.*, a.full_name AS recorded_by_name
     FROM tbl_part_payments pp
     LEFT JOIN ${TABLES.ADMINS} a ON a.id = pp.recorded_by_admin
     WHERE pp.loan_application_id = ?
     ORDER BY pp.payment_date DESC, pp.id DESC`,
    [loanApplicationId]
  );
}

/**
 * Apply part-payment amount to pending EMIs (FIFO).
 */
async function allocatePartPaymentToRepayments(loanApplicationId, amount, connection = null) {
  const exec = connection
    ? (sql, params) => connection.execute(sql, params)
    : (sql, params) => db.query(sql, params);

  let remaining = num(amount);
  const pendingQuery = `SELECT id, emi_number, amount, COALESCE(penalty_component, 0) AS penalty_component
     FROM ${TABLES.REPAYMENTS}
     WHERE loan_application_id = ? AND status = 'pending'
     ORDER BY emi_number ASC`;
  const pendingParams = [loanApplicationId];
  const pending = connection
    ? (await connection.execute(pendingQuery, pendingParams))[0]
    : await db.queryAll(pendingQuery, pendingParams);

  let allocated = 0;
  for (const emi of pending) {
    if (remaining <= 0) break;
    const due = num(emi.amount) + num(emi.penalty_component);
    if (due <= 0) continue;
    if (remaining + 0.001 >= due) {
      await exec(
        `UPDATE ${TABLES.REPAYMENTS}
         SET status = 'paid', paid_at = NOW(), payment_mode = 'part_payment',
             notes = CONCAT(COALESCE(notes, ''), ' | Part payment allocation')
         WHERE id = ? AND status = 'pending'`,
        [emi.id]
      );
      remaining -= due;
      allocated += due;
    }
  }

  return { allocated, unallocated: Math.max(0, remaining) };
}

async function recordPartPayment(loanApplicationId, adminId, payload = {}) {
  const amount = num(payload.amount);
  if (amount <= 0) throw new Error('Part payment amount must be greater than zero');

  const loan = await db.select(
    TABLES.LOAN_APPLICATIONS,
    'id, user_id, application_status, lead_id, loan_account_number, approved_amount, principal_amount',
    'id = ?',
    [loanApplicationId]
  );
  if (!loan) throw new Error('Loan application not found');
  if (!['disbursed', 'defaulted'].includes(loan.application_status)) {
    throw new Error('Part payments can only be recorded on active disbursed accounts');
  }

  const collectionService = require('../../../collection/services/collectionService');
  const settlementDetails = await collectionService.getLoanSettlementDetails(loanApplicationId);
  const outstanding = num(settlementDetails.totalOutstanding);
  if (outstanding > 0 && amount > outstanding + 0.01) {
    throw new Error(`Amount exceeds outstanding balance (₹${outstanding.toFixed(2)})`);
  }

  const paymentDate = payload.paymentDate || getDbTimestamp().slice(0, 10);
  const paymentMode = String(payload.paymentMode || 'cash').trim() || 'cash';
  const referenceNo = payload.referenceNo ? String(payload.referenceNo).trim() : null;
  const remarks = payload.remarks ? String(payload.remarks).trim() : null;

  const connection = await db.beginTransaction();
  try {
    const insertResult = await connection.execute(
      `INSERT INTO tbl_part_payments
       (loan_application_id, user_id, amount, payment_date, payment_mode, reference_no,
        recorded_by_admin, remarks, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'recorded', NOW(), NOW())`,
      [loanApplicationId, loan.user_id, amount, paymentDate, paymentMode, referenceNo, adminId, remarks]
    );
    const partPaymentId = insertResult[0].insertId;

    const { allocated, unallocated } = await allocatePartPaymentToRepayments(
      loanApplicationId,
      amount,
      connection
    );

    const status = allocated > 0 ? 'allocated' : 'recorded';
    await connection.execute(
      `UPDATE tbl_part_payments
       SET allocated_amount = ?, status = ?, updated_at = NOW()
       WHERE id = ?`,
      [allocated, status, partPaymentId]
    );

    await ledgerService.postBalancedEntry({
      transactionId: `PARTPAY-${partPaymentId}-${Date.now()}`,
      loanId: loanApplicationId,
      userId: loan.user_id,
      entryType: 'PART_PAYMENT',
      adminId,
      connection,
      postings: [
        {
          accountName: 'Cash_At_Bank',
          accountType: 'asset',
          debit: amount,
          description: `Part payment #${partPaymentId} for ${publicLoanRef(loan) || loanApplicationId}`,
        },
        {
          accountName: 'Loan_Receivable',
          accountType: 'asset',
          credit: amount,
          description: `Part payment #${partPaymentId}`,
        },
      ],
    });

    await db.commit(connection);

    await loanClosureService.tryCloseLoanIfFullyPaid(loanApplicationId, {
      remarkLine: 'Auto-closed after part payment',
    });

    return {
      id: partPaymentId,
      loanApplicationId,
      amount,
      allocatedAmount: allocated,
      unallocatedAmount: unallocated,
      paymentDate,
      paymentMode,
      referenceNo,
      remarks,
      status,
    };
  } catch (err) {
    await db.rollback(connection);
    throw err;
  }
}

module.exports = {
  getPartPayments,
  getPartialCreditForRepayment,
  recordPartPayment,
  allocatePartPaymentToRepayments,
};
