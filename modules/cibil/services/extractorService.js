const db = require('../../../config/database');
const TABLES = require('../../../config/tables');

const DEFAULT_STATUSES = ['disbursed', 'closed', 'settled', 'defaulted'];
const DEFAULT_BATCH = Math.max(50, parseInt(process.env.CIBIL_BATCH_SIZE || '500', 10) || 500);

/**
 * Paginated extract of LOS loans eligible for CIBIL reporting.
 */
async function extractEligibleLoans({
  startDate,
  endDate,
  statuses = DEFAULT_STATUSES,
  state = null,
  afterId = 0,
  limit = DEFAULT_BATCH,
} = {}) {
  const where = [
    'l.application_status IN (?)',
    'l.disbursed_at IS NOT NULL',
  ];
  const params = [statuses.length ? statuses : DEFAULT_STATUSES];

  if (startDate && endDate) {
    where.push('l.disbursed_at BETWEEN ? AND ?');
    params.push(`${startDate} 00:00:00`, `${endDate} 23:59:59`);
  } else if (startDate) {
    where.push('l.disbursed_at >= ?');
    params.push(`${startDate} 00:00:00`);
  } else if (endDate) {
    where.push('l.disbursed_at <= ?');
    params.push(`${endDate} 23:59:59`);
  }

  if (state) {
    where.push('COALESCE(p.state, "") = ?');
    params.push(state);
  }

  where.push('l.id > ?');
  params.push(afterId || 0);

  const sql = `
    SELECT
      l.id AS loan_application_id,
      l.user_id,
      l.lead_id,
      l.loan_account_number,
      l.application_status,
      l.principal_amount,
      l.approved_amount,
      l.total_repayment_amount,
      l.tenure_days,
      l.approved_tenure_months,
      l.applied_interest_rate_daily,
      l.approved_interest_rate,
      l.disbursed_at,
      l.closed_at,
      l.due_date,
      l.product_id,
      p.full_name,
      p.dob,
      p.gender,
      p.pancard,
      p.mobile AS profile_mobile,
      p.personal_email,
      p.office_email,
      p.current_address,
      p.address,
      p.city,
      p.state,
      p.pincode,
      p.employment_type,
      p.net_monthly_income,
      u.mobile AS user_mobile,
      u.email AS user_email,
      u.customer_code,
      ${require('../../../config/loanTermsDefaults').sqlString(require('../../../config/loanTermsDefaults').getLoanTerms().scheme_code)} AS product_code,
      ${require('../../../config/loanTermsDefaults').sqlString(require('../../../config/loanTermsDefaults').getLoanTerms().repayment_type)} AS repayment_type,
      pan.pan_number AS verified_pan,
      pan.full_name AS pan_full_name,
      pan.dob AS pan_dob
    FROM ${TABLES.LOAN_APPLICATIONS} l
    INNER JOIN ${TABLES.USER_PROFILES} p ON p.user_id = l.user_id
    INNER JOIN ${TABLES.USERS} u ON u.id = l.user_id
    LEFT JOIN ${TABLES.PAN_VERIFICATIONS} pan
      ON pan.user_id = l.user_id AND pan.status IN ('verified', 'success', 'VALID')
    WHERE ${where.join(' AND ')}
    ORDER BY l.id ASC
    LIMIT ?
  `;
  params.push(Math.min(Math.max(1, limit), 2000));

  const rows = await db.queryAll(sql, params);
  return rows || [];
}

async function countEligibleLoans(filters = {}) {
  const where = [
    'l.application_status IN (?)',
    'l.disbursed_at IS NOT NULL',
  ];
  const statuses = filters.statuses?.length ? filters.statuses : DEFAULT_STATUSES;
  const params = [statuses];

  if (filters.startDate && filters.endDate) {
    where.push('l.disbursed_at BETWEEN ? AND ?');
    params.push(`${filters.startDate} 00:00:00`, `${filters.endDate} 23:59:59`);
  }
  if (filters.state) {
    where.push('COALESCE(p.state, "") = ?');
    params.push(filters.state);
  }

  const row = await db.query(
    `SELECT COUNT(*) AS cnt
     FROM ${TABLES.LOAN_APPLICATIONS} l
     INNER JOIN ${TABLES.USER_PROFILES} p ON p.user_id = l.user_id
     WHERE ${where.join(' AND ')}`,
    params
  );
  return parseInt(row?.cnt || 0, 10);
}

/**
 * Load repayment aggregates for a set of loan application ids.
 */
async function loadRepaymentAggregates(loanIds) {
  if (!loanIds?.length) return new Map();
  const rows = await db.queryAll(
    `SELECT
       loan_application_id,
       SUM(CASE WHEN status = 'paid' THEN amount ELSE 0 END) AS paid_amount,
       SUM(CASE WHEN status = 'pending' AND due_date < CURDATE() THEN amount + IFNULL(penalty_component, 0) ELSE 0 END) AS overdue_amount,
       MAX(CASE WHEN status = 'paid' THEN COALESCE(paid_at, payment_date) END) AS last_payment_at,
       MAX(CASE WHEN status = 'pending' AND due_date < CURDATE() THEN DATEDIFF(CURDATE(), due_date) ELSE 0 END) AS max_dpd,
       MIN(CASE WHEN status = 'pending' THEN amount END) AS next_emi_amount,
       SUM(CASE WHEN status IN ('pending', 'under_review') THEN amount + IFNULL(penalty_component, 0) ELSE 0 END) AS outstanding_amount
     FROM ${TABLES.REPAYMENTS}
     WHERE loan_application_id IN (?)
     GROUP BY loan_application_id`,
    [loanIds]
  );
  const map = new Map();
  for (const r of rows || []) {
    map.set(Number(r.loan_application_id), r);
  }
  return map;
}

async function loadSettlementAmounts(loanIds) {
  if (!loanIds?.length) return new Map();
  try {
    const rows = await db.queryAll(
      `SELECT loan_application_id, proposed_settlement_amount, status
       FROM ${TABLES.SETTLEMENT_REQUESTS}
       WHERE loan_application_id IN (?)
         AND status IN ('approved', 'settlement_paid')
       ORDER BY id DESC`,
      [loanIds]
    );
    const map = new Map();
    for (const r of rows || []) {
      const id = Number(r.loan_application_id);
      if (!map.has(id)) map.set(id, r);
    }
    return map;
  } catch (_) {
    return new Map();
  }
}

module.exports = {
  DEFAULT_STATUSES,
  DEFAULT_BATCH,
  extractEligibleLoans,
  countEligibleLoans,
  loadRepaymentAggregates,
  loadSettlementAmounts,
};
