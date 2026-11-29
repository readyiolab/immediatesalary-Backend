/**
 * Loan Book MIS data access.
 *
 * Every function runs a single bulk statement (CTEs + grouped joins) so the
 * number of queries never grows with the number of loans or payments.
 *
 * Receipts are the ledger's Cash_At_Bank debits for cash-in entry types (the same
 * definition the dashboard and finance summary use). Each receipt's date is the
 * real collection/payment date of the source row encoded in transaction_id,
 * falling back to the ledger posting date.
 */
const db = require('../../../config/database');
const TABLES = require('../../../config/tables');
const { CASH_IN_ENTRY_TYPES_SQL } = require('../../../config/constants');
const {
  LOAN_BOOK_APPLICATION_STATUSES_SQL,
  INVALID_RECEIPT_SOURCE_STATUSES,
} = require('../config/loanBookConstants');

const LEDGER_ENTRIES = 'tbl_ledger_entries';
const PART_PAYMENTS = 'tbl_part_payments';

/**
 * Punch columns are utf8mb4_unicode_ci; part payments and settlements are
 * utf8mb4_general_ci. A CASE or IN across both throws "Illegal mix of collations".
 */
const uni = (expr) => `CONVERT(${expr} USING utf8mb4) COLLATE utf8mb4_unicode_ci`;

/** Same collation as source_status. A plain string list mixes collations and fails the query. */
const INVALID_SOURCE_STATUSES_SQL = INVALID_RECEIPT_SOURCE_STATUSES.map((s) => uni(`'${s}'`)).join(', ');

/**
 * Loans in the book as on `asOnDate`, plus customer columns, filtered by the
 * filters that can be expressed directly in SQL.
 */
function buildLoansCte(asOnDate, filters = {}) {
  const where = [
    `la.application_status IN (${LOAN_BOOK_APPLICATION_STATUSES_SQL})`,
    'la.disbursed_at IS NOT NULL',
    'la.disbursed_at < DATE_ADD(?, INTERVAL 1 DAY)',
  ];
  const params = [asOnDate];

  if (filters.loanId) {
    where.push('la.id = ?');
    params.push(filters.loanId);
  }
  if (filters.cmId) {
    where.push('u.customer_code = ?');
    params.push(filters.cmId);
  }
  if (filters.loanAccount) {
    where.push('la.loan_account_number = ?');
    params.push(filters.loanAccount);
  }
  if (filters.state) {
    where.push('up.state = ?');
    params.push(filters.state);
  }
  if (filters.city) {
    where.push('up.city = ?');
    params.push(filters.city);
  }
  if (filters.fromDate) {
    where.push('la.disbursed_at >= ?');
    params.push(filters.fromDate);
  }
  if (filters.toDate) {
    where.push('la.disbursed_at < DATE_ADD(?, INTERVAL 1 DAY)');
    params.push(filters.toDate);
  }
  if (filters.disbMonth) {
    where.push("DATE_FORMAT(la.disbursed_at, '%Y-%m') = ?");
    params.push(filters.disbMonth);
  }

  const sql = `
  loans AS (
    SELECT la.id, la.user_id, la.loan_account_number, la.lead_id,
           la.submitted_at, la.created_at, la.approved_amount, la.principal_amount, la.approved_at,
           la.uw_decision_at, la.disbursed_at, la.disbursement_amount, la.fee_breakdown,
           la.processing_fee_amount, la.applied_interest_rate_daily, la.processing_fee_percent,
           la.contract_repayment_amount, la.total_repayment_amount, la.tenure_days, la.due_date,
           la.lender_loan_number, la.loan_cycle, la.application_status, la.closed_at,
           u.customer_code, up.full_name, up.gender, up.pancard, up.city, up.state,
           up.company_name, up.net_monthly_income
    FROM ${TABLES.LOAN_APPLICATIONS} la
    LEFT JOIN ${TABLES.USERS} u ON u.id = la.user_id
    LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = la.user_id
    WHERE ${where.join(' AND ')}
  )`;
  return { sql, params };
}

/** Cash receipts for the loans CTE, with source row resolution. No parameters. */
const RECEIPTS_CTES = `
  cash AS (
    SELECT l.id AS ledger_id, l.loan_application_id AS loan_id, l.debit AS amount,
           l.transaction_id, l.entry_type, l.created_at,
           CASE
             WHEN l.transaction_id LIKE 'COLL-PUNCH-%' OR l.transaction_id LIKE 'COLL-PART-%'
                  OR l.transaction_id LIKE 'COLL-PREPAY-%' THEN 'punch'
             WHEN l.transaction_id LIKE 'PARTPAY-%' THEN 'part_payment'
             WHEN l.transaction_id LIKE 'REPAY-ADM-%' OR l.transaction_id LIKE 'REPAY-PROOF-%' THEN 'repayment_ext'
             WHEN l.transaction_id LIKE 'REPAY-%' THEN 'repayment'
             WHEN l.transaction_id LIKE 'SETTLE-%' THEN 'settlement'
             ELSE 'ledger'
           END AS source_type
    FROM loans ln
    JOIN ${LEDGER_ENTRIES} l
      ON l.loan_application_id = ln.id
     AND l.account_name = 'Cash_At_Bank'
     AND l.entry_type IN (${CASH_IN_ENTRY_TYPES_SQL})
  ),
  cash_src AS (
    SELECT c.*,
           CAST(CASE
             WHEN c.source_type IN ('punch', 'repayment_ext')
               THEN SUBSTRING_INDEX(SUBSTRING_INDEX(c.transaction_id, '-', 3), '-', -1)
             WHEN c.source_type IN ('part_payment', 'repayment', 'settlement')
               THEN SUBSTRING_INDEX(SUBSTRING_INDEX(c.transaction_id, '-', 2), '-', -1)
             ELSE NULL
           END AS UNSIGNED) AS source_id
    FROM cash c
  ),
  settle_punch AS (
    SELECT cp.settlement_request_id, MAX(cp.collection_date) AS collection_date,
           MAX(cp.payment_mode) AS payment_mode, MAX(cp.reference_no) AS reference_no
    FROM loans ln
    JOIN ${TABLES.COLLECTION_PUNCHES} cp
      ON cp.loan_application_id = ln.id
     AND cp.status = 'approved'
     AND cp.settlement_request_id IS NOT NULL
    GROUP BY cp.settlement_request_id
  ),
  receipts_src AS (
    SELECT cs.ledger_id, cs.loan_id, cs.amount, cs.transaction_id, cs.entry_type, cs.source_type, cs.source_id,
           cs.created_at,
           DATE(CASE cs.source_type
             WHEN 'punch' THEN cp.collection_date
             WHEN 'part_payment' THEN pp.payment_date
             WHEN 'repayment' THEN COALESCE(rp.payment_date, rp.paid_at)
             WHEN 'repayment_ext' THEN COALESCE(rp.payment_date, rp.paid_at)
             WHEN 'settlement' THEN sp.collection_date
           END) AS source_date,
           CASE cs.source_type
             WHEN 'punch' THEN ${uni('cp.status')}
             WHEN 'part_payment' THEN ${uni('pp.status')}
             WHEN 'repayment' THEN ${uni('rp.status')}
             WHEN 'repayment_ext' THEN ${uni('rp.status')}
             WHEN 'settlement' THEN ${uni('sr.status')}
           END AS source_status,
           CASE cs.source_type
             WHEN 'punch' THEN ${uni('cp.remarks')}
             WHEN 'part_payment' THEN ${uni('pp.remarks')}
             WHEN 'settlement' THEN ${uni('sr.approval_remarks')}
           END AS source_remarks,
           CASE cs.source_type
             WHEN 'punch' THEN ${uni('cp.collection_type')}
             WHEN 'part_payment' THEN ${uni("'part_payment'")}
             WHEN 'settlement' THEN ${uni("'settlement'")}
           END AS collection_type,
           CASE cs.source_type
             WHEN 'punch' THEN ${uni('cp.payment_mode')}
             WHEN 'part_payment' THEN ${uni('pp.payment_mode')}
             WHEN 'repayment' THEN ${uni('rp.payment_mode')}
             WHEN 'repayment_ext' THEN ${uni('rp.payment_mode')}
             WHEN 'settlement' THEN ${uni('sp.payment_mode')}
           END AS payment_mode,
           CASE cs.source_type
             WHEN 'punch' THEN ${uni('cp.reference_no')}
             WHEN 'part_payment' THEN ${uni('pp.reference_no')}
             WHEN 'repayment' THEN ${uni('COALESCE(rp.utr_number, rp.transaction_id)')}
             WHEN 'repayment_ext' THEN ${uni('COALESCE(rp.utr_number, rp.transaction_id)')}
             WHEN 'settlement' THEN ${uni('sp.reference_no')}
           END AS reference_no,
           CASE
             WHEN cs.source_type = 'ledger' THEN 0
             WHEN cs.source_type = 'punch' AND (cp.id IS NULL OR cp.loan_application_id <> cs.loan_id) THEN 1
             WHEN cs.source_type = 'part_payment' AND (pp.id IS NULL OR pp.loan_application_id <> cs.loan_id) THEN 1
             WHEN cs.source_type IN ('repayment', 'repayment_ext') AND (rp.id IS NULL OR rp.loan_application_id <> cs.loan_id) THEN 1
             WHEN cs.source_type = 'settlement' AND (sr.id IS NULL OR sr.loan_application_id <> cs.loan_id) THEN 1
             ELSE 0
           END AS unmapped
    FROM cash_src cs
    LEFT JOIN ${TABLES.COLLECTION_PUNCHES} cp ON cs.source_type = 'punch' AND cp.id = cs.source_id
    LEFT JOIN ${PART_PAYMENTS} pp ON cs.source_type = 'part_payment' AND pp.id = cs.source_id
    LEFT JOIN ${TABLES.REPAYMENTS} rp ON cs.source_type IN ('repayment', 'repayment_ext') AND rp.id = cs.source_id
    LEFT JOIN ${TABLES.SETTLEMENT_REQUESTS} sr ON cs.source_type = 'settlement' AND sr.id = cs.source_id
    LEFT JOIN settle_punch sp ON cs.source_type = 'settlement' AND sp.settlement_request_id = cs.source_id
  ),
  receipts AS (
    SELECT rs.*,
           COALESCE(rs.source_date, DATE(rs.created_at)) AS receipt_date,
           CASE WHEN rs.source_date IS NULL THEN 0 ELSE 1 END AS date_from_source,
           CASE WHEN LOWER(${uni("COALESCE(rs.source_status, '')")}) IN (${INVALID_SOURCE_STATUSES_SQL}) THEN 0 ELSE 1 END AS is_valid
    FROM receipts_src rs
  )`;

/** Per-loan schedule: final due date and schedule total. No parameters. */
const SCHEDULE_CTE = `
  sched AS (
    SELECT r.loan_application_id, MAX(r.due_date) AS due_date, SUM(r.amount) AS schedule_total
    FROM loans ln
    JOIN ${TABLES.REPAYMENTS} r ON r.loan_application_id = ln.id
    GROUP BY r.loan_application_id
  ),
  due AS (
    SELECT l.id AS loan_id, COALESCE(s.due_date, DATE(l.due_date)) AS due_date, s.schedule_total
    FROM loans l
    LEFT JOIN sched s ON s.loan_application_id = l.id
  )`;

const FEE_JSON = (path) =>
  `NULLIF(CAST(IF(JSON_VALID(la.fee_breakdown), JSON_UNQUOTE(JSON_EXTRACT(la.fee_breakdown, '${path}')), NULL) AS DECIMAL(12,2)), 0)`;

/**
 * One row per loan with every input the calculation engine needs.
 * Receipt totals are NOT computed here: loanPortfolioService derives them from
 * fetchReceiptLines so the Loan Book and the Payments Ledger share one source.
 */
async function fetchLoanRows(asOnDate, filters = {}) {
  const loans = buildLoansCte(asOnDate, filters);
  const sql = `
  WITH ${loans.sql},
  ${SCHEDULE_CTE},
  cyc AS (
    SELECT la2.id, ROW_NUMBER() OVER (PARTITION BY la2.user_id ORDER BY la2.disbursed_at, la2.id) AS rn
    FROM (SELECT DISTINCT user_id FROM loans) u
    JOIN ${TABLES.LOAN_APPLICATIONS} la2
      ON la2.user_id = u.user_id
     AND la2.disbursed_at IS NOT NULL
     AND la2.application_status IN (${LOAN_BOOK_APPLICATION_STATUSES_SQL})
  ),
  cib_loan AS (
    SELECT loan_application_id, cibil_score FROM (
      SELECT c.loan_application_id, c.cibil_score,
             ROW_NUMBER() OVER (PARTITION BY c.loan_application_id ORDER BY c.id DESC) AS rn
      FROM loans ln
      JOIN ${TABLES.CIBIL_REPORTS} c ON c.loan_application_id = ln.id
    ) t WHERE t.rn = 1
  ),
  cib_user AS (
    SELECT user_id, cibil_score FROM (
      SELECT c.user_id, c.cibil_score,
             ROW_NUMBER() OVER (PARTITION BY c.user_id ORDER BY c.id DESC) AS rn
      FROM (SELECT DISTINCT user_id FROM loans) u
      JOIN ${TABLES.CIBIL_REPORTS} c ON c.user_id = u.user_id
    ) t WHERE t.rn = 1
  ),
  settle AS (
    SELECT sr.loan_application_id, 1 AS has_settlement
    FROM loans ln
    JOIN ${TABLES.SETTLEMENT_REQUESTS} sr
      ON sr.loan_application_id = ln.id
     AND sr.status IN ('settlement_paid', 'completed')
     AND (sr.action_taken_at IS NULL OR sr.action_taken_at < DATE_ADD(?, INTERVAL 1 DAY))
    GROUP BY sr.loan_application_id
  ),
  prepay AS (
    SELECT cp.loan_application_id, 1 AS has_prepayment
    FROM loans ln
    JOIN ${TABLES.COLLECTION_PUNCHES} cp
      ON cp.loan_application_id = ln.id
     AND cp.status = 'approved'
     AND cp.collection_type = 'prepayment'
     AND cp.collection_date <= ?
    GROUP BY cp.loan_application_id
  )
  SELECT
    la.id AS loanId,
    la.user_id AS userId,
    la.customer_code AS cmId,
    la.loan_account_number AS loanAccount,
    la.lead_id AS leadId,
    'Direct' AS leadSource,
    la.full_name AS cmName,
    la.gender AS gender,
    la.pancard AS panNo,
    DATE_FORMAT(COALESCE(la.submitted_at, la.created_at), '%Y-%m-%d') AS loginDate,
    la.city AS city,
    la.state AS state,
    la.company_name AS employerName,
    CASE WHEN cl.loan_application_id IS NOT NULL THEN cl.cibil_score ELSE cu.cibil_score END AS cibilScore,
    CASE WHEN cl.loan_application_id IS NOT NULL OR cu.user_id IS NOT NULL THEN 1 ELSE 0 END AS cibilReportFound,
    la.net_monthly_income AS monthlyIncome,
    COALESCE(la.approved_amount, la.principal_amount) AS loanSanctioned,
    DATE_FORMAT(COALESCE(la.approved_at, la.uw_decision_at), '%Y-%m-%d') AS sanctionDate,
    DATE_FORMAT(la.disbursed_at, '%Y-%m-%d') AS disbursalDate,
    la.disbursement_amount AS netDisbAmount,
    COALESCE(${FEE_JSON('$._calculated.total_fees')}, la.processing_fee_amount) AS pfDeduction,
    ${FEE_JSON('$._calculated.gst_on_fees')} AS gstAmount,
    la.applied_interest_rate_daily AS roiPercentPerDay,
    la.processing_fee_percent AS pfPercent,
    COALESCE(la.contract_repayment_amount, ${FEE_JSON('$._calculated.total_repayment')},
             NULLIF(la.total_repayment_amount, 0), d.schedule_total) AS repaymentAmountDue,
    la.tenure_days AS tenureDays,
    DATE_FORMAT(d.due_date, '%Y-%m-%d') AS repaymentDueDate,
    la.lender_loan_number AS aarshLoanNumber,
    la.loan_cycle AS storedLoanCycle,
    cyc.rn AS computedLoanCycle,
    la.application_status AS systemStatus,
    DATE_FORMAT(la.closed_at, '%Y-%m-%d') AS closedAt,
    COALESCE(st.has_settlement, 0) AS hasSettlement,
    COALESCE(pr.has_prepayment, 0) AS hasPrepayment,
    COUNT(*) OVER (PARTITION BY la.loan_account_number) AS lanCount
  FROM loans la
  LEFT JOIN due d ON d.loan_id = la.id
  LEFT JOIN cyc ON cyc.id = la.id
  LEFT JOIN cib_loan cl ON cl.loan_application_id = la.id
  LEFT JOIN cib_user cu ON cu.user_id = la.user_id
  LEFT JOIN settle st ON st.loan_application_id = la.id
  LEFT JOIN prepay pr ON pr.loan_application_id = la.id
  ORDER BY la.disbursed_at, la.id`;

  const params = [...loans.params, asOnDate, asOnDate];
  return db.queryAll(sql, params);
}

/**
 * One row per receipt dated on or before asOnDate, for the same loan set.
 * Loan Book totals and the Payments Ledger are both built from this result.
 */
async function fetchReceiptLines(asOnDate, filters = {}) {
  const loans = buildLoansCte(asOnDate, filters);
  const sql = `
  WITH ${loans.sql},
  ${RECEIPTS_CTES},
  ${SCHEDULE_CTE}
  SELECT r.ledger_id AS ledgerId,
         r.loan_id AS loanId,
         la.loan_account_number AS loanAccount,
         la.customer_code AS cmId,
         la.full_name AS customerName,
         DATE_FORMAT(d.due_date, '%Y-%m-%d') AS dueDate,
         DATE_FORMAT(r.receipt_date, '%Y-%m-%d') AS paymentDate,
         r.amount AS amount,
         r.reference_no AS referenceNo,
         r.payment_mode AS paymentMode,
         r.transaction_id AS transactionId,
         r.entry_type AS entryType,
         r.source_type AS sourceType,
         r.source_id AS sourceId,
         r.source_status AS sourceStatus,
         r.source_remarks AS sourceRemarks,
         r.collection_type AS collectionType,
         r.unmapped AS unmapped,
         r.date_from_source AS dateFromSource,
         r.is_valid AS isValid
  FROM receipts r
  JOIN loans la ON la.id = r.loan_id
  LEFT JOIN due d ON d.loan_id = r.loan_id
  WHERE r.receipt_date <= ?
  ORDER BY r.receipt_date, r.ledger_id`;
  return db.queryAll(sql, [...loans.params, asOnDate]);
}

/** Resolve a loan id from a numeric id or a LAN. */
async function findLoanIdByRef(loanRef) {
  const ref = String(loanRef || '').trim();
  if (!ref) return null;
  const row = /^\d+$/.test(ref)
    ? await db.query(`SELECT id FROM ${TABLES.LOAN_APPLICATIONS} WHERE id = ?`, [Number(ref)])
    : await db.query(`SELECT id FROM ${TABLES.LOAN_APPLICATIONS} WHERE loan_account_number = ?`, [ref]);
  return row ? row.id : null;
}

module.exports = {
  fetchLoanRows,
  fetchReceiptLines,
  findLoanIdByRef,
};
