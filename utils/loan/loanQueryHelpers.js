const db = require('../../config/database');
const TABLES = require('../../config/tables');
const { APPLICATION_STATUS } = require('../../config/constants');

const INACTIVE_APPLICATION_STATUSES = [
  APPLICATION_STATUS.CLOSED,
  APPLICATION_STATUS.SETTLEMENT_CLOSED,
  APPLICATION_STATUS.REJECTED,
  APPLICATION_STATUS.DEFAULTED,
  APPLICATION_STATUS.CANCELLED,
  APPLICATION_STATUS.OFFER_REJECTED,
  'offer_rejected'
];

const PREVIOUS_LOAN_STATUSES = [
  APPLICATION_STATUS.CLOSED,
  APPLICATION_STATUS.REJECTED,
  APPLICATION_STATUS.CANCELLED,
  'offer_rejected'
];

/**
 * Count closed/rejected/cancelled applications (returning-user signal).
 */
async function countPreviousLoans(userId) {
  return db.count(
    TABLES.LOAN_APPLICATIONS,
    'user_id = ? AND application_status IN (?, ?, ?, ?)',
    [userId, ...PREVIOUS_LOAN_STATUSES]
  );
}

/**
 * Next pending EMI due date for one application (indexed lookup, no global GROUP BY).
 */
async function fetchNextPendingDueDate(loanApplicationId) {
  if (!loanApplicationId) return null;
  const row = await db.query(
    `SELECT MIN(due_date) AS due_date
     FROM ${TABLES.REPAYMENTS}
     WHERE loan_application_id = ? AND status = ?`,
    [loanApplicationId, 'pending']
  );
  return row?.due_date || null;
}

async function attachNextPendingDueDate(application) {
  if (!application?.id) return application;
  const dueDate = await fetchNextPendingDueDate(application.id);
  if (dueDate) application.repayment_due_date = dueDate;
  return application;
}

/**
 * Batch-attach next due dates for a page of applications (one IN query).
 */
async function attachNextPendingDueDates(applications) {
  if (!applications?.length) return applications;

  const ids = applications.map((a) => a.id).filter(Boolean);
  if (!ids.length) return applications;

  const placeholders = ids.map(() => '?').join(',');
  const rows = await db.queryAll(
    `SELECT loan_application_id, MIN(due_date) AS due_date
     FROM ${TABLES.REPAYMENTS}
     WHERE status = ? AND loan_application_id IN (${placeholders})
     GROUP BY loan_application_id`,
    ['pending', ...ids]
  );

  const dueByAppId = new Map(rows.map((r) => [r.loan_application_id, r.due_date]));
  for (const app of applications) {
    const due = dueByAppId.get(app.id);
    if (due) app.repayment_due_date = due;
  }
  return applications;
}

const ACTIVE_APPLICATION_COLUMNS =
  'id, user_id, lead_id, loan_account_number, application_status, customer_status, internal_status, ' +
  'principal_amount, approved_amount, tenure_days, applied_interest_rate_daily, ' +
  'total_repayment_amount, total_deductions, disbursement_amount, fee_breakdown, due_date, ' +
  'purpose, created_at, submitted_at, disbursed_at, offer_sent_at, video_declaration_url, ' +
  'esign_request_id, esign_status, reloan_auto_submit, reloan_initiated_by, reloan_error';

/**
 * Latest non-terminal loan application for a user.
 */
async function fetchActiveApplication(userId, options = {}) {
  const { attachDueDate = true } = options;
  const placeholders = INACTIVE_APPLICATION_STATUSES.map(() => '?').join(', ');
  const application = await db.query(
    `SELECT ${ACTIVE_APPLICATION_COLUMNS}
     FROM ${TABLES.LOAN_APPLICATIONS}
     WHERE user_id = ? AND application_status NOT IN (${placeholders})
     ORDER BY created_at DESC
     LIMIT 1`,
    [userId, ...INACTIVE_APPLICATION_STATUSES]
  );

  if (!application) return null;

  const offerPhaseStatuses = ['offer_sent', 'pending_offer', 'approved'];
  if (attachDueDate && !offerPhaseStatuses.includes(application.application_status)) {
    await attachNextPendingDueDate(application);
  }
  return application;
}

/**
 * Active (non-terminal) application id for BRE / staff verification hooks.
 * Prefer workflow app over arbitrary latest row by created_at.
 */
async function resolveActiveApplicationIdForUser(userId) {
  const application = await fetchActiveApplication(userId, { attachDueDate: false });
  return application?.id || null;
}

/**
 * Repayment aggregate for one loan (counts, pending amount, overdue).
 */
async function fetchRepaymentAggregate(loanApplicationId) {
  if (!loanApplicationId) return null;
  return db.query(
    `SELECT
       COUNT(*) AS total,
       SUM(CASE WHEN status = 'paid' THEN 1 ELSE 0 END) AS paid,
       SUM(CASE WHEN status = 'under_review' THEN 1 ELSE 0 END) AS under_review,
       SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
       SUM(CASE WHEN status = 'pending' THEN amount ELSE 0 END) AS pending_amount,
       MIN(CASE WHEN status = 'pending' THEN due_date END) AS next_due_date,
       SUM(CASE WHEN status = 'pending' AND due_date < CURDATE() THEN 1 ELSE 0 END) AS overdue_count
     FROM ${TABLES.REPAYMENTS}
     WHERE loan_application_id = ?`,
    [loanApplicationId]
  );
}

function formatRepaymentSummary(agg, fallbackDueDate = null) {
  if (!agg || Number(agg.total) <= 0) return null;

  const overdueCount = Number(agg.overdue_count || 0);
  return {
    total: Number(agg.total),
    paid: Number(agg.paid || 0),
    underReview: Number(agg.under_review || 0),
    pending: Number(agg.pending || 0),
    pendingAmount: Number(agg.pending_amount || 0),
    nextDueDate: agg.next_due_date || fallbackDueDate || null,
    isOverdue: overdueCount > 0,
    overdueCount,
  };
}

module.exports = {
  INACTIVE_APPLICATION_STATUSES,
  PREVIOUS_LOAN_STATUSES,
  ACTIVE_APPLICATION_COLUMNS,
  countPreviousLoans,
  fetchNextPendingDueDate,
  attachNextPendingDueDate,
  attachNextPendingDueDates,
  fetchActiveApplication,
  resolveActiveApplicationIdForUser,
  fetchRepaymentAggregate,
  formatRepaymentSummary,
};
