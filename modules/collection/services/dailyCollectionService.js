/**
 * Daily Collection Dashboard — ledger-accurate receipts (Cash_At_Bank).
 * Scale path: SQL totals + LIMIT pages + SQL summary GROUP BY + single-flight.
 */
const moment = require('moment');
const db = require('../../../config/database');
const TABLES = require('../../../config/tables');
const { CASH_IN_ENTRY_TYPES_SQL } = require('../../../config/constants');
const { INVALID_RECEIPT_SOURCE_STATUSES } = require('../../mis/config/loanBookConstants');
const { collectionAssignSql } = require('../utils/collectionScope');

const LEDGER_ENTRIES = 'tbl_ledger_entries';
const PART_PAYMENTS = 'tbl_part_payments';
const IST_OFFSET = 330;

const uni = (expr) => `CONVERT(${expr} USING utf8mb4) COLLATE utf8mb4_unicode_ci`;
const INVALID_SOURCE_STATUSES_SQL = INVALID_RECEIPT_SOURCE_STATUSES.map((s) => uni(`'${s}'`)).join(', ');

/** In-process single-flight for identical totals/summary keys (stampede collapse). */
const inflight = new Map();
function singleFlight(key, fn) {
  if (inflight.has(key)) return inflight.get(key);
  const p = Promise.resolve()
    .then(fn)
    .finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

function istMoment(input) {
  if (input) return moment(input).utcOffset(IST_OFFSET);
  return moment().utcOffset(IST_OFFSET);
}

/** IST calendar day → UTC half-open [start, end) as MySQL datetime strings. */
function istDayToUtcRange(fromYmd, toYmd) {
  const startUtc = moment
    .utc(`${fromYmd}T00:00:00`)
    .subtract(IST_OFFSET, 'minutes')
    .format('YYYY-MM-DD HH:mm:ss');
  const endUtc = moment
    .utc(`${toYmd}T00:00:00`)
    .subtract(IST_OFFSET, 'minutes')
    .add(1, 'day')
    .format('YYYY-MM-DD HH:mm:ss');
  // Widen ledger created_at bound slightly for source_date lag (punch backdates).
  const ledgerStartUtc = moment
    .utc(`${fromYmd}T00:00:00`)
    .subtract(IST_OFFSET, 'minutes')
    .subtract(14, 'days')
    .format('YYYY-MM-DD HH:mm:ss');
  const ledgerEndUtc = moment
    .utc(`${toYmd}T00:00:00`)
    .subtract(IST_OFFSET, 'minutes')
    .add(2, 'days')
    .format('YYYY-MM-DD HH:mm:ss');
  return { startUtc, endUtc, ledgerStartUtc, ledgerEndUtc };
}

function resolveDateWindow(period = 'today', fromDate, toDate) {
  const now = istMoment();
  const today = now.format('YYYY-MM-DD');
  switch (String(period || 'today').toLowerCase()) {
    case 'yesterday': {
      const y = now.clone().subtract(1, 'day').format('YYYY-MM-DD');
      return { from: y, to: y, period: 'yesterday' };
    }
    case 'last_7_days':
    case 'last7':
      return {
        from: now.clone().subtract(6, 'day').format('YYYY-MM-DD'),
        to: today,
        period: 'last_7_days',
      };
    case 'last_30_days':
    case 'last30':
      return {
        from: now.clone().subtract(29, 'day').format('YYYY-MM-DD'),
        to: today,
        period: 'last_30_days',
      };
    case 'custom': {
      const from = fromDate || today;
      const to = toDate || from;
      return { from, to: to < from ? from : to, period: 'custom' };
    }
    case 'week':
      return {
        from: now.clone().startOf('isoWeek').format('YYYY-MM-DD'),
        to: now.clone().endOf('isoWeek').format('YYYY-MM-DD'),
        period: 'week',
      };
    case 'month':
      return {
        from: now.clone().startOf('month').format('YYYY-MM-DD'),
        to: now.clone().endOf('month').format('YYYY-MM-DD'),
        period: 'month',
      };
    case 'today':
    default:
      return { from: today, to: today, period: 'today' };
  }
}

function scopeKey(assignedTo) {
  if (assignedTo == null) return 'all';
  const ids = (Array.isArray(assignedTo) ? assignedTo : [assignedTo])
    .map((id) => parseInt(id, 10))
    .filter((id) => Number.isFinite(id))
    .sort((a, b) => a - b);
  return ids.length ? ids.join(',') : 'none';
}

let _hasCollectionAssigneeCol = null;
async function hasCollectionAssigneeColumn() {
  if (_hasCollectionAssigneeCol != null) return _hasCollectionAssigneeCol;
  try {
    const row = await db.query(
      `SELECT COUNT(*) AS c FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE()
         AND TABLE_NAME = ?
         AND COLUMN_NAME = 'collection_assigned_to'`,
      [TABLES.LOAN_APPLICATIONS]
    );
    _hasCollectionAssigneeCol = Number(row?.c || 0) > 0;
  } catch {
    _hasCollectionAssigneeCol = false;
  }
  return _hasCollectionAssigneeCol;
}

/**
 * Receipt CTEs with early ledger created_at bounds (params appended by callers).
 * Placeholder markers: __LEDGER_START__ / __LEDGER_END__ replaced with ? and params.
 */
async function buildScopedReceiptsSql(assignedTo, { withLedgerDateBound = true } = {}) {
  const hasAssignee = await hasCollectionAssigneeColumn();
  const assign = hasAssignee
    ? collectionAssignSql('la.collection_assigned_to', assignedTo)
    : { sql: '', params: [] };
  const assigneeSelect = hasAssignee
    ? 'la.collection_assigned_to'
    : 'NULL AS collection_assigned_to';

  const ledgerDateSql = withLedgerDateBound
    ? ` AND l.created_at >= ? AND l.created_at < ?`
    : '';
  // Prefer loans with in-window Cash_At_Bank activity (semi-join) over all disbursed loans.
  const loanActivitySql = withLedgerDateBound
    ? ` AND EXISTS (
          SELECT 1 FROM ${LEDGER_ENTRIES} lx
          WHERE lx.loan_application_id = la.id
            AND lx.account_name = 'Cash_At_Bank'
            AND lx.entry_type IN (${CASH_IN_ENTRY_TYPES_SQL})
            AND lx.debit > 0
            AND lx.created_at >= ? AND lx.created_at < ?
        )`
    : '';

  const sql = `
  loans AS (
    SELECT la.id, la.user_id, la.loan_account_number, la.lead_id, ${assigneeSelect},
           la.application_status, u.customer_code, u.mobile AS user_mobile,
           up.full_name, up.mobile AS profile_mobile
    FROM ${TABLES.LOAN_APPLICATIONS} la
    LEFT JOIN ${TABLES.USERS} u ON u.id = la.user_id
    LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = la.user_id
    WHERE la.disbursed_at IS NOT NULL
      AND la.application_status IN ('disbursed','closed','closed_without_full_penalty','settlement_closed','defaulted')
      ${assign.sql}
      ${loanActivitySql}
  ),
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
     AND l.debit > 0
     ${ledgerDateSql}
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
           MAX(cp.payment_mode) AS payment_mode, MAX(cp.reference_no) AS reference_no,
           MAX(cp.requested_by) AS requested_by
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
           CASE cs.source_type
             WHEN 'punch' THEN cp.requested_by
             WHEN 'settlement' THEN sp.requested_by
             ELSE NULL
           END AS actor_admin_id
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
           CASE WHEN LOWER(${uni("COALESCE(rs.source_status, '')")}) IN (${INVALID_SOURCE_STATUSES_SQL}) THEN 0 ELSE 1 END AS is_valid
    FROM receipts_src rs
  )`;

  return {
    sql,
    assignParams: assign.params,
    hasAssignee,
    withLedgerDateBound,
  };
}

/** UTC half-open IST day bounds for ledger EXISTS + cash join (two placeholder pairs). */
function ledgerBoundParams(from, to, withLedgerDateBound) {
  if (!withLedgerDateBound) return [];
  const { ledgerStartUtc, ledgerEndUtc } = istDayToUtcRange(from, to);
  return [ledgerStartUtc, ledgerEndUtc, ledgerStartUtc, ledgerEndUtc];
}

function mapPaymentMode(rawMode, sourceType, transactionId) {
  const mode = String(rawMode || '').toLowerCase();
  const txn = String(transactionId || '').toLowerCase();
  if (mode.includes('easebuzz') || mode.includes('easycollect') || txn.includes('irp') || mode.includes('enach')) {
    if (mode.includes('enach') || mode.includes('nach')) return 'Easebuzz eNACH';
    return 'Easebuzz';
  }
  if (mode.includes('upi') || mode === 'upi') return 'UPI';
  if (mode.includes('neft') || mode.includes('imps') || mode.includes('rtgs')) return 'NEFT';
  if (sourceType === 'punch' || mode.includes('cash') || mode.includes('collection')) return 'Punch';
  if (sourceType === 'part_payment') return mode.includes('easebuzz') ? 'Easebuzz' : 'Other';
  if (mode) return String(rawMode).replace(/_/g, ' ');
  return 'Other';
}

function formatCollectorLabel(fullName, roleName, id) {
  const name = String(fullName || '').trim();
  const role = String(roleName || '').trim();
  if (name && role) return `${name} (${role})`;
  if (name) return name;
  if (id) return `Collector #${id}`;
  return null;
}

function isOnlinePaymentSource(sourceType, paymentMode, transactionId) {
  const mode = String(paymentMode || '').toLowerCase();
  const txn = String(transactionId || '').toLowerCase();
  const src = String(sourceType || '').toLowerCase();
  if (src === 'punch' || src === 'settlement') return false;
  return (
    mode.includes('easebuzz') ||
    mode.includes('upi') ||
    mode.includes('enach') ||
    mode.includes('easycollect') ||
    txn.includes('irp') ||
    /^\d{8,}$/.test(txn)
  );
}

function collectorLabelForRow(r, nameById) {
  const id = r.collectorId != null ? Number(r.collectorId) : null;
  if (id && Number.isFinite(id) && id > 0) {
    return nameById.get(id) || `Collector #${id}`;
  }
  if (isOnlinePaymentSource(r.sourceType, r.paymentMode || r.paymentModeRaw, r.transactionId || r.ledgerTxnId)) {
    return 'Online Payment';
  }
  return 'Unassigned';
}

async function resolveCollectorLabels(collectorIds = []) {
  const ids = [...new Set(
    (collectorIds || [])
      .map((id) => Number(id))
      .filter((id) => Number.isFinite(id) && id > 0)
  )];
  const nameById = new Map();
  if (!ids.length) return nameById;

  const ph = ids.map(() => '?').join(',');
  const admins = await db
    .queryAll(
      `SELECT a.id, a.full_name,
              COALESCE(r.role_name, a.role) AS role_name
       FROM ${TABLES.ADMINS} a
       LEFT JOIN ${TABLES.ROLES} r ON r.id = a.role_id
       WHERE a.id IN (${ph})`,
      ids
    )
    .catch(() => []);

  for (const a of admins || []) {
    const id = Number(a.id);
    nameById.set(id, formatCollectorLabel(a.full_name, a.role_name, id) || `Collector #${id}`);
  }
  return nameById;
}

function mapRow(r, nameById = null) {
  const collectorId = r.collectorId != null ? Number(r.collectorId) : null;
  const paymentMode = mapPaymentMode(r.paymentModeRaw, r.sourceType, r.transactionId);
  const base = {
    ledgerId: Number(r.ledgerId),
    loanId: Number(r.loanId),
    userId: Number(r.userId),
    loanAccountNumber: r.loanAccountNumber || null,
    leadId: r.leadId || null,
    customerId: r.customerCode || String(r.userId),
    customerName: r.customerName || 'Customer',
    mobile: r.mobile || null,
    collectorId: Number.isFinite(collectorId) && collectorId > 0 ? collectorId : null,
    amount: Math.round(Number(r.amount || 0) * 100) / 100,
    paymentDate: r.paymentDate,
    paymentTime: r.paymentTime || null,
    paidAt: r.paidAt,
    paymentMode,
    transactionId: r.referenceNo || r.transactionId || String(r.ledgerId),
    ledgerTxnId: r.transactionId,
    sourceType: r.sourceType,
    status: 'Success',
  };
  base.collectorName = collectorLabelForRow(
    { ...base, paymentModeRaw: r.paymentModeRaw },
    nameById || new Map()
  );
  return base;
}

/** Lightweight SQL totals — no row hydration. */
async function getCollectionTotals(from, to, assignedTo = null) {
  const key = `totals:${scopeKey(assignedTo)}:${from}:${to}`;
  return singleFlight(key, async () => {
    const scoped = await buildScopedReceiptsSql(assignedTo, { withLedgerDateBound: true });
    const sql = `
    WITH ${scoped.sql}
    SELECT COALESCE(SUM(r.amount), 0) AS totalCollectedAmount,
           COUNT(*) AS successfulTxnCount,
           COUNT(DISTINCT la.user_id) AS customerCount
    FROM receipts r
    JOIN loans la ON la.id = r.loan_id
    WHERE r.is_valid = 1
      AND r.receipt_date >= ?
      AND r.receipt_date <= ?`;
    const params = [
      ...scoped.assignParams,
      ...ledgerBoundParams(from, to, true),
      from,
      to,
    ];
    const row = await db.query(sql, params);
    return {
      totalCollectedAmount: Math.round(Number(row?.totalCollectedAmount || 0) * 100) / 100,
      successfulTxnCount: Number(row?.successfulTxnCount || 0),
      customerCount: Number(row?.customerCount || 0),
    };
  });
}

/** True SQL pagination. */
async function getCollectionPage(from, to, assignedTo, page, limit) {
  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const pageLimit = Math.min(200, Math.max(1, parseInt(limit, 10) || 50));
  const offset = (pageNum - 1) * pageLimit;

  const scoped = await buildScopedReceiptsSql(assignedTo, { withLedgerDateBound: true });
  const sql = `
  WITH ${scoped.sql}
  SELECT r.ledger_id AS ledgerId,
         r.loan_id AS loanId,
         la.user_id AS userId,
         la.loan_account_number AS loanAccountNumber,
         la.lead_id AS leadId,
         la.customer_code AS customerCode,
         la.full_name AS customerName,
         COALESCE(la.user_mobile, la.profile_mobile) AS mobile,
         COALESCE(r.actor_admin_id, la.collection_assigned_to) AS collectorId,
         r.amount AS amount,
         DATE_FORMAT(r.receipt_date, '%Y-%m-%d') AS paymentDate,
         DATE_FORMAT(DATE_ADD(r.created_at, INTERVAL ${IST_OFFSET} MINUTE), '%H:%i:%S') AS paymentTime,
         r.created_at AS paidAt,
         r.payment_mode AS paymentModeRaw,
         r.reference_no AS referenceNo,
         r.transaction_id AS transactionId,
         r.source_type AS sourceType
  FROM receipts r
  JOIN loans la ON la.id = r.loan_id
  WHERE r.is_valid = 1
    AND r.receipt_date >= ?
    AND r.receipt_date <= ?
  ORDER BY r.receipt_date DESC, r.ledger_id DESC
  LIMIT ? OFFSET ?`;
  const params = [
    ...scoped.assignParams,
    ...ledgerBoundParams(from, to, true),
    from,
    to,
    pageLimit,
    offset,
  ];
  const rows = await db.queryAll(sql, params);
  const nameById = await resolveCollectorLabels((rows || []).map((r) => r.collectorId));
  return {
    page: pageNum,
    limit: pageLimit,
    rows: (rows || []).map((r) => mapRow(r, nameById)),
  };
}

async function workflowCountsInRange(from, to, assignedTo = null) {
  const hasAssignee = await hasCollectionAssigneeColumn();
  const assign = hasAssignee
    ? collectionAssignSql('la.collection_assigned_to', assignedTo)
    : { sql: '', params: [] };
  const joinLoan = assign.sql
    ? ` INNER JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = pt.loan_application_id`
    : '';
  const joinPunchLoan = assign.sql
    ? ` INNER JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = cp.loan_application_id`
    : '';

  const { startUtc, endUtc } = istDayToUtcRange(from, to);

  const [failedTxns, pendingTxns, pendingPunches] = await Promise.all([
    db.query(
      `SELECT COUNT(*) AS count
       FROM ${TABLES.PAYMENT_TRANSACTIONS} pt
       ${joinLoan}
       WHERE pt.provider = 'easebuzz'
         AND pt.status IN ('failed', 'verification_failed', 'initiation_failed')
         AND pt.updated_at >= ?
         AND pt.updated_at < ?
         ${assign.sql}`,
      [startUtc, endUtc, ...assign.params]
    ).catch(() => ({ count: 0 })),
    db.query(
      `SELECT COUNT(*) AS count
       FROM ${TABLES.PAYMENT_TRANSACTIONS} pt
       ${joinLoan}
       WHERE pt.provider = 'easebuzz'
         AND pt.status IN ('initiating', 'initiated', 'verifying')
         AND pt.updated_at >= ?
         AND pt.updated_at < ?
         ${assign.sql}`,
      [startUtc, endUtc, ...assign.params]
    ).catch(() => ({ count: 0 })),
    db.query(
      `SELECT COUNT(*) AS count
       FROM ${TABLES.COLLECTION_PUNCHES} cp
       ${joinPunchLoan}
       WHERE cp.status = 'pending_approval'
         AND (
           (cp.collection_date IS NOT NULL AND cp.collection_date >= ? AND cp.collection_date <= ?)
           OR (cp.collection_date IS NULL AND cp.created_at >= ? AND cp.created_at < ?)
         )
         ${assign.sql}`,
      [from, to, startUtc, endUtc, ...assign.params]
    ).catch(() => ({ count: 0 })),
  ]);

  return {
    failedTxnCount: Number(failedTxns?.count || 0),
    pendingTxnCount: Number(pendingTxns?.count || 0) + Number(pendingPunches?.count || 0),
    pendingGatewayCount: Number(pendingTxns?.count || 0),
    pendingPunchCount: Number(pendingPunches?.count || 0),
  };
}

async function getCollectionSummary({
  period = 'last_30_days',
  fromDate,
  toDate,
  assignedTo = null,
} = {}) {
  const window = resolveDateWindow(period, fromDate, toDate);
  const key = `summary:${scopeKey(assignedTo)}:${window.from}:${window.to}`;

  return singleFlight(key, async () => {
    const totals = await getCollectionTotals(window.from, window.to, assignedTo);
    const scoped = await buildScopedReceiptsSql(assignedTo, { withLedgerDateBound: true });
    const baseParams = [
      ...scoped.assignParams,
      ...ledgerBoundParams(window.from, window.to, true),
      window.from,
      window.to,
    ];

    const [dailyRows, weeklyRows, monthlyRows, customerRows, collectorRows] = await Promise.all([
      db.queryAll(
        `WITH ${scoped.sql}
         SELECT DATE_FORMAT(r.receipt_date, '%Y-%m-%d') AS date,
                COALESCE(SUM(r.amount), 0) AS amount,
                COUNT(*) AS txnCount,
                COUNT(DISTINCT la.user_id) AS customerCount
         FROM receipts r
         JOIN loans la ON la.id = r.loan_id
         WHERE r.is_valid = 1 AND r.receipt_date >= ? AND r.receipt_date <= ?
         GROUP BY DATE(r.receipt_date)
         ORDER BY date DESC`,
        baseParams
      ),
      db.queryAll(
        `WITH ${scoped.sql}
         SELECT CONCAT(YEARWEEK(r.receipt_date, 3), '') AS weekKey,
                DATE_FORMAT(r.receipt_date, '%x-W%v') AS week,
                COALESCE(SUM(r.amount), 0) AS amount,
                COUNT(*) AS txnCount
         FROM receipts r
         JOIN loans la ON la.id = r.loan_id
         WHERE r.is_valid = 1 AND r.receipt_date >= ? AND r.receipt_date <= ?
         GROUP BY YEARWEEK(r.receipt_date, 3)
         ORDER BY weekKey DESC`,
        baseParams
      ),
      db.queryAll(
        `WITH ${scoped.sql}
         SELECT DATE_FORMAT(r.receipt_date, '%Y-%m') AS month,
                COALESCE(SUM(r.amount), 0) AS amount,
                COUNT(*) AS txnCount
         FROM receipts r
         JOIN loans la ON la.id = r.loan_id
         WHERE r.is_valid = 1 AND r.receipt_date >= ? AND r.receipt_date <= ?
         GROUP BY DATE_FORMAT(r.receipt_date, '%Y-%m')
         ORDER BY month DESC`,
        baseParams
      ),
      db.queryAll(
        `WITH ${scoped.sql}
         SELECT la.user_id AS userId,
                la.customer_code AS customerId,
                la.full_name AS customerName,
                COALESCE(SUM(r.amount), 0) AS amount,
                COUNT(*) AS txnCount
         FROM receipts r
         JOIN loans la ON la.id = r.loan_id
         WHERE r.is_valid = 1 AND r.receipt_date >= ? AND r.receipt_date <= ?
         GROUP BY la.user_id, la.customer_code, la.full_name
         ORDER BY amount DESC
         LIMIT 100`,
        baseParams
      ),
      db.queryAll(
        `WITH ${scoped.sql}
         SELECT CASE
                  WHEN COALESCE(r.actor_admin_id, la.collection_assigned_to) IS NOT NULL
                    THEN COALESCE(r.actor_admin_id, la.collection_assigned_to)
                  WHEN r.source_type IN ('punch', 'settlement') THEN NULL
                  ELSE -1
                END AS collectorId,
                COALESCE(SUM(r.amount), 0) AS amount,
                COUNT(*) AS txnCount,
                COUNT(DISTINCT la.user_id) AS customerCount
         FROM receipts r
         JOIN loans la ON la.id = r.loan_id
         WHERE r.is_valid = 1 AND r.receipt_date >= ? AND r.receipt_date <= ?
         GROUP BY CASE
                  WHEN COALESCE(r.actor_admin_id, la.collection_assigned_to) IS NOT NULL
                    THEN COALESCE(r.actor_admin_id, la.collection_assigned_to)
                  WHEN r.source_type IN ('punch', 'settlement') THEN NULL
                  ELSE -1
                END
         ORDER BY amount DESC`,
        baseParams
      ),
    ]);

    const collectorNames = await resolveCollectorLabels(
      (collectorRows || []).map((c) => c.collectorId)
    );

    const round = (n) => Math.round(Number(n || 0) * 100) / 100;

    return {
      period: window.period,
      from: window.from,
      to: window.to,
      timezone: 'Asia/Kolkata',
      totals,
      daily: (dailyRows || []).map((d) => ({
        date: d.date,
        amount: round(d.amount),
        txnCount: Number(d.txnCount || 0),
        customerCount: Number(d.customerCount || 0),
      })),
      weekly: (weeklyRows || []).map((w) => ({
        week: w.week,
        amount: round(w.amount),
        txnCount: Number(w.txnCount || 0),
      })),
      monthly: (monthlyRows || []).map((m) => ({
        month: m.month,
        amount: round(m.amount),
        txnCount: Number(m.txnCount || 0),
      })),
      customerWise: (customerRows || []).map((c) => ({
        userId: Number(c.userId),
        customerId: c.customerId || String(c.userId),
        customerName: c.customerName || 'Customer',
        amount: round(c.amount),
        txnCount: Number(c.txnCount || 0),
      })),
      collectorWise: (collectorRows || []).map((c) => {
        const rawId = c.collectorId != null ? Number(c.collectorId) : null;
        const id = Number.isFinite(rawId) && rawId > 0 ? rawId : null;
        let collectorName = 'Unassigned';
        if (id) {
          collectorName = collectorNames.get(id) || `Collector #${id}`;
        } else if (rawId === -1) {
          collectorName = 'Online Payment';
        }
        return {
          collectorId: id,
          collectorName,
          amount: round(c.amount),
          txnCount: Number(c.txnCount || 0),
          customerCount: Number(c.customerCount || 0),
        };
      }),
    };
  });
}

async function getDailyCollections({
  period = 'today',
  fromDate,
  toDate,
  assignedTo = null,
  page = 1,
  limit = 50,
  includeSummary = false,
  summaryPeriod,
} = {}) {
  const window = resolveDateWindow(period, fromDate, toDate);
  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const pageLimit = Math.min(200, Math.max(1, parseInt(limit, 10) || 50));

  const needSummary =
    includeSummary === true ||
    includeSummary === 1 ||
    includeSummary === '1' ||
    includeSummary === 'true';

  const summaryWindow = needSummary
    ? resolveDateWindow(summaryPeriod || period, fromDate, toDate)
    : null;

  const [totals, pageData, workflow, summary] = await Promise.all([
    getCollectionTotals(window.from, window.to, assignedTo),
    getCollectionPage(window.from, window.to, assignedTo, pageNum, pageLimit),
    workflowCountsInRange(window.from, window.to, assignedTo),
    needSummary
      ? getCollectionSummary({
          period: summaryWindow.period,
          fromDate: summaryWindow.from,
          toDate: summaryWindow.to,
          assignedTo,
        })
      : Promise.resolve(null),
  ]);

  const loanIds = [...new Set(pageData.rows.map((r) => r.loanId))];
  const outstandingByLoan = new Map();
  if (loanIds.length) {
    const ph = loanIds.map(() => '?').join(',');
    const outs = await db.queryAll(
      `SELECT loan_application_id AS loanId,
              COALESCE(SUM(amount + COALESCE(penalty_component, 0)), 0) AS outstanding
       FROM ${TABLES.REPAYMENTS}
       WHERE loan_application_id IN (${ph})
         AND status IN ('pending', 'overdue', 'under_review')
       GROUP BY loan_application_id`,
      loanIds
    );
    for (const o of outs || []) {
      outstandingByLoan.set(Number(o.loanId), Math.round(Number(o.outstanding || 0) * 100) / 100);
    }
  }

  return {
    period: window.period,
    from: window.from,
    to: window.to,
    timezone: 'Asia/Kolkata',
    totals: {
      ...totals,
      failedTxnCount: workflow.failedTxnCount,
      pendingTxnCount: workflow.pendingTxnCount,
      pendingGatewayCount: workflow.pendingGatewayCount,
      pendingPunchCount: workflow.pendingPunchCount,
    },
    rows: pageData.rows.map((r) => ({
      ...r,
      outstandingAmount: outstandingByLoan.get(r.loanId) ?? null,
    })),
    pagination: {
      page: pageNum,
      limit: pageLimit,
      total: totals.successfulTxnCount,
      totalPages: Math.ceil(totals.successfulTxnCount / pageLimit) || 1,
    },
    summary: summary || undefined,
  };
}

async function getCustomerPaymentHistory(userId, { assignedTo = null } = {}) {
  const uid = Number(userId);
  if (!Number.isFinite(uid)) {
    const err = new Error('Invalid customer id');
    err.statusCode = 400;
    throw err;
  }

  const hasAssignee = await hasCollectionAssigneeColumn();
  const assign = hasAssignee
    ? collectionAssignSql('la.collection_assigned_to', assignedTo)
    : { sql: '', params: [] };
  const assigneeCol = hasAssignee ? 'la.collection_assigned_to' : 'NULL AS collection_assigned_to';
  const loans = await db.queryAll(
    `SELECT la.id, la.loan_account_number, la.lead_id, la.application_status,
            la.approved_amount, la.principal_amount, la.disbursement_amount,
            la.total_repayment_amount, ${assigneeCol},
            u.customer_code, u.mobile AS user_mobile,
            up.full_name, up.mobile AS profile_mobile
     FROM ${TABLES.LOAN_APPLICATIONS} la
     LEFT JOIN ${TABLES.USERS} u ON u.id = la.user_id
     LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = la.user_id
     WHERE la.user_id = ?
       AND la.disbursed_at IS NOT NULL
       ${assign.sql}
     ORDER BY la.id DESC`,
    [uid, ...assign.params]
  );

  if (!loans?.length) {
    const err = new Error('Customer loans not found in your collection scope');
    err.statusCode = 404;
    throw err;
  }

  const today = istMoment().format('YYYY-MM-DD');
  const loanIds = loans.map((l) => Number(l.id));
  // Lifetime for one customer — no ledger date bound; loans already filtered to user.
  const scoped = await buildScopedReceiptsSql(assignedTo, { withLedgerDateBound: false });
  const ph = loanIds.map(() => '?').join(',');
  const receiptSql = `
  WITH ${scoped.sql}
  SELECT r.ledger_id AS ledgerId,
         r.loan_id AS loanId,
         r.amount AS amount,
         DATE_FORMAT(r.receipt_date, '%Y-%m-%d') AS paymentDate,
         DATE_FORMAT(DATE_ADD(r.created_at, INTERVAL ${IST_OFFSET} MINUTE), '%H:%i:%S') AS paymentTime,
         r.payment_mode AS paymentModeRaw,
         r.reference_no AS referenceNo,
         r.transaction_id AS transactionId,
         r.source_type AS sourceType
  FROM receipts r
  WHERE r.is_valid = 1
    AND r.loan_id IN (${ph})
    AND r.receipt_date <= ?
  ORDER BY r.receipt_date DESC, r.ledger_id DESC
  LIMIT 500`;
  const receipts = await db.queryAll(receiptSql, [...scoped.assignParams, ...loanIds, today]);

  const outstandingRows = await db.queryAll(
    `SELECT loan_application_id AS loanId,
            COALESCE(SUM(amount + COALESCE(penalty_component, 0)), 0) AS outstanding
     FROM ${TABLES.REPAYMENTS}
     WHERE loan_application_id IN (${ph})
       AND status IN ('pending', 'overdue', 'under_review')
     GROUP BY loan_application_id`,
    loanIds
  );
  const outstandingByLoan = new Map(
    (outstandingRows || []).map((o) => [Number(o.loanId), Math.round(Number(o.outstanding || 0) * 100) / 100])
  );

  const transactions = (receipts || []).map((r) => ({
    ledgerId: Number(r.ledgerId),
    loanId: Number(r.loanId),
    amount: Math.round(Number(r.amount || 0) * 100) / 100,
    paymentDate: r.paymentDate,
    paymentTime: r.paymentTime,
    paymentMode: mapPaymentMode(r.paymentModeRaw, r.sourceType, r.transactionId),
    transactionId: r.referenceNo || r.transactionId,
    status: 'Success',
  }));

  const totalRepaid = Math.round(transactions.reduce((s, t) => s + t.amount, 0) * 100) / 100;
  const totalOutstanding =
    Math.round(loanIds.reduce((s, id) => s + (outstandingByLoan.get(id) || 0), 0) * 100) / 100;

  const profile = loans[0];
  return {
    customer: {
      userId: uid,
      customerId: profile.customer_code || String(uid),
      customerName: profile.full_name || 'Customer',
      mobile: profile.user_mobile || profile.profile_mobile || null,
    },
    totals: {
      totalRepaid,
      totalOutstanding,
      transactionCount: transactions.length,
    },
    loans: loans.map((l) => ({
      loanId: Number(l.id),
      loanAccountNumber: l.loan_account_number,
      leadId: l.lead_id,
      status: l.application_status,
      loanAmount: Number(l.approved_amount || l.principal_amount || 0),
      outstandingAmount: outstandingByLoan.get(Number(l.id)) || 0,
    })),
    transactions,
  };
}

async function exportDailyCollections({
  period = 'today',
  fromDate,
  toDate,
  assignedTo = null,
  format = 'csv',
} = {}) {
  const window = resolveDateWindow(period, fromDate, toDate);
  const [totals, summary] = await Promise.all([
    getCollectionTotals(window.from, window.to, assignedTo),
    getCollectionSummary({ period, fromDate, toDate, assignedTo }),
  ]);

  // Page through SQL in chunks (avoid one giant hydration)
  const pageLimit = 500;
  const totalPages = Math.max(1, Math.ceil(totals.successfulTxnCount / pageLimit));
  const allRows = [];
  for (let p = 1; p <= totalPages && p <= 40; p += 1) {
    const page = await getCollectionPage(window.from, window.to, assignedTo, p, pageLimit);
    allRows.push(...page.rows);
    if (page.rows.length < pageLimit) break;
  }

  const sheetRows = allRows.map((r) => ({
    'Customer Name': r.customerName,
    'Customer ID': r.customerId,
    'Loan Account Number': r.loanAccountNumber || '',
    'Mobile Number': r.mobile || '',
    'Payment Amount': r.amount,
    'Payment Date': r.paymentDate,
    'Payment Time': r.paymentTime || '',
    'Payment Mode': r.paymentMode,
    'Transaction ID': r.transactionId,
    'Payment Status': r.status,
  }));

  const fileBase = `daily-collections_${window.from}_${window.to}`;
  const fmt = String(format || 'csv').toLowerCase() === 'xlsx' ? 'xlsx' : 'csv';

  if (fmt === 'xlsx') {
    const XLSX = require('xlsx');
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(sheetRows), 'Collections');
    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.json_to_sheet(summary.daily || []),
      'Daily Summary'
    );
    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.json_to_sheet(summary.collectorWise || []),
      'By Collector'
    );
    return {
      format: 'xlsx',
      fileName: `${fileBase}.xlsx`,
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      body: XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }),
    };
  }

  const headers = Object.keys(
    sheetRows[0] || {
      'Customer Name': '',
      'Customer ID': '',
      'Loan Account Number': '',
      'Mobile Number': '',
      'Payment Amount': '',
      'Payment Date': '',
      'Payment Time': '',
      'Payment Mode': '',
      'Transaction ID': '',
      'Payment Status': '',
    }
  );
  const escape = (v) => {
    const s = v == null ? '' : String(v);
    if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  };
  const lines = [
    headers.join(','),
    ...sheetRows.map((row) => headers.map((h) => escape(row[h])).join(',')),
  ];
  return {
    format: 'csv',
    fileName: `${fileBase}.csv`,
    contentType: 'text/csv; charset=utf-8',
    body: Buffer.from(lines.join('\n'), 'utf8'),
  };
}

/** Back-compat: totals only (no rows). Prefer getCollectionTotals. */
async function sumCollectedInRange(from, to, assignedTo = null) {
  const totals = await getCollectionTotals(from, to, assignedTo);
  return { ...totals, rows: [] };
}

module.exports = {
  resolveDateWindow,
  sumCollectedInRange,
  getCollectionTotals,
  getCollectionPage,
  getDailyCollections,
  getCustomerPaymentHistory,
  getCollectionSummary,
  exportDailyCollections,
  scopeKey,
};
