/**
 * Loads the disbursed book and asks the pure calculator for the dashboard.
 * Receipts are the same valid cash-ledger lines the Loan Book uses. A reversed
 * part payment is already dropped there, so it is not subtracted a second time.
 */
const db = require('../../../config/database');
const TABLES = require('../../../config/tables');
const { LOAN_BOOK_APPLICATION_STATUSES_SQL } = require('../config/loanBookConstants');
const { fetchReceiptLines } = require('./loanBookQuery');
const { buildCollectionDashboard } = require('./collectionDashboardCalculation');

const FAILED_STATUSES = new Set(['failed', 'failure', 'bounced', 'bounce', 'rejected', 'usercancelled', 'user_cancelled', 'dropped', 'expired']);
const SUCCESS_STATUSES = new Set(['success', 'successful', 'paid', 'captured', 'settled', 'completed']);
const IGNORED_STATUSES = new Set(['initiated', 'pending', 'created', 'cancelled', 'canceled', 'test', '']);

function outcomeOf(status) {
  const value = String(status || '').trim().toLowerCase();
  if (IGNORED_STATUSES.has(value)) return null;
  if (FAILED_STATUSES.has(value)) return 'failed';
  if (SUCCESS_STATUSES.has(value)) return 'success';
  return null;
}

async function safeAll(sql, params) {
  try {
    return await db.queryAll(sql, params);
  } catch (err) {
    if (err && (err.code === 'ER_NO_SUCH_TABLE' || err.errno === 1146)) return [];
    throw err;
  }
}

async function fetchInstallments(asOnDate) {
  return db.queryAll(
    `SELECT r.id AS repaymentId,
            r.loan_application_id AS loanId,
            r.emi_number AS emiNumber,
            DATE_FORMAT(r.due_date, '%Y-%m-%d') AS dueDate,
            r.amount AS amount,
            r.penalty_component AS penalty,
            r.failure_reason AS failureReason,
            la.application_status AS loanStatus,
            COALESCE(la.loan_cycle, 1) AS loanCycle,
            la.tenure_days AS tenureDays,
            la.loan_account_number AS loanAccount,
            la.assigned_to AS agentId,
            u.customer_code AS customerCode,
            up.full_name AS customerName,
            up.state AS state,
            ag.full_name AS agentName
     FROM ${TABLES.REPAYMENTS} r
     JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = r.loan_application_id
     LEFT JOIN ${TABLES.USERS} u ON u.id = la.user_id
     LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = la.user_id
     LEFT JOIN ${TABLES.ADMINS} ag ON ag.id = la.assigned_to
     WHERE la.application_status IN (${LOAN_BOOK_APPLICATION_STATUSES_SQL})
       AND la.disbursed_at IS NOT NULL
       AND la.disbursed_at < DATE_ADD(?, INTERVAL 1 DAY)
       AND r.due_date IS NOT NULL`,
    [asOnDate]
  );
}

async function fetchAttempts(asOnDate) {
  const gateway = await safeAll(
    `SELECT id, loan_application_id AS loanId, repayment_id AS repaymentId, amount, status,
            DATE_FORMAT(created_at, '%Y-%m-%d') AS attemptDate
     FROM ${TABLES.PAYMENT_TRANSACTIONS}
     WHERE txn_type IN ('auto_debit', 'one_time')
       AND loan_application_id IS NOT NULL
       AND created_at < DATE_ADD(?, INTERVAL 1 DAY)`,
    [asOnDate]
  );
  const attempts = [];
  const seenRepayments = new Set();
  for (const row of gateway) {
    const outcome = outcomeOf(row.status);
    if (!outcome) continue;
    attempts.push({
      id: row.id,
      loanId: row.loanId,
      repaymentId: row.repaymentId,
      amount: row.amount,
      outcome,
      attemptDate: row.attemptDate,
    });
    if (row.repaymentId != null) seenRepayments.add(Number(row.repaymentId));
  }
  const failures = await safeAll(
    `SELECT r.id AS repaymentId, r.loan_application_id AS loanId, r.amount AS amount,
            DATE_FORMAT(r.due_date, '%Y-%m-%d') AS attemptDate
     FROM ${TABLES.REPAYMENTS} r
     JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = r.loan_application_id
     WHERE r.failure_reason IS NOT NULL AND r.failure_reason <> ''
       AND la.disbursed_at IS NOT NULL
       AND la.disbursed_at < DATE_ADD(?, INTERVAL 1 DAY)
       AND r.due_date < DATE_ADD(?, INTERVAL 1 DAY)`,
    [asOnDate, asOnDate]
  );
  for (const row of failures) {
    if (seenRepayments.has(Number(row.repaymentId))) continue;
    attempts.push({
      id: `repay-${row.repaymentId}`,
      loanId: row.loanId,
      repaymentId: row.repaymentId,
      amount: row.amount,
      outcome: 'failed',
      attemptDate: row.attemptDate,
    });
  }
  return attempts;
}

async function fetchPtps(asOnDate) {
  return safeAll(
    `SELECT p.id, p.loan_application_id AS loanId, p.promise_amount AS promiseAmount,
            p.ptp_status AS status,
            DATE_FORMAT(p.promise_date, '%Y-%m-%d') AS promiseDate,
            DATE_FORMAT(p.created_at, '%Y-%m-%d') AS createdDate,
            up.full_name AS customerName,
            la.loan_account_number AS loanAccount
     FROM tbl_collection_ptp p
     JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = p.loan_application_id
     LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = la.user_id
     WHERE la.disbursed_at IS NOT NULL
       AND la.disbursed_at < DATE_ADD(?, INTERVAL 1 DAY)`,
    [asOnDate]
  );
}

async function fetchFollowUps(asOnDate) {
  return safeAll(
    `SELECT f.loan_application_id AS loanId, f.follow_up_status AS status,
            DATE_FORMAT(COALESCE(f.next_follow_up_date, f.created_at), '%Y-%m-%d') AS followUpDate,
            ag.full_name AS agentName
     FROM ${TABLES.COLLECTION_FOLLOWUPS} f
     JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = f.loan_application_id
     LEFT JOIN ${TABLES.ADMINS} ag ON ag.id = f.admin_id
     WHERE la.disbursed_at IS NOT NULL
       AND la.disbursed_at < DATE_ADD(?, INTERVAL 1 DAY)`,
    [asOnDate]
  );
}

async function fetchReminders(asOnDate) {
  return safeAll(
    `SELECT reminder_type AS reminderType, DATE_FORMAT(sent_at, '%Y-%m-%d') AS sentDate
     FROM ${TABLES.REMINDER_LOGS}
     WHERE status = 'sent' AND sent_at < DATE_ADD(?, INTERVAL 1 DAY)`,
    [asOnDate]
  );
}

async function loadInputs(asOnDate) {
  const [installments, receiptLines, attempts, ptps, followUps, reminders] = await Promise.all([
    fetchInstallments(asOnDate),
    fetchReceiptLines(asOnDate, {}),
    fetchAttempts(asOnDate),
    fetchPtps(asOnDate),
    fetchFollowUps(asOnDate),
    fetchReminders(asOnDate),
  ]);
  const receipts = (receiptLines || [])
    .filter((row) => Number(row.isValid) !== 0 && Number(row.amount) > 0)
    .map((row) => ({
      id: row.ledgerId,
      loanId: row.loanId,
      amount: row.amount,
      paymentDate: row.paymentDate,
      paymentMode: row.paymentMode,
    }));
  return { installments, receipts, attempts, ptps, followUps, reminders };
}

async function getCollectionDashboard(asOnDate, filters = {}) {
  const inputs = await loadInputs(asOnDate);
  return buildCollectionDashboard({
    asOnDate,
    generatedAt: new Date().toISOString(),
    filters,
    ...inputs,
  });
}

module.exports = {
  getCollectionDashboard,
  outcomeOf,
};
