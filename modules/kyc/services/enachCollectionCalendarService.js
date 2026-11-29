const db = require('../../../config/database');
const TABLES = require('../../../config/tables');
const moment = require('moment');
const { indiaTodayISO, addCalendarDays } = require('../../../utils/date/indiaCalendar');
const enachEligibilityService = require('./enachEligibilityService');
const enachCollectionSettingsService = require('./enachCollectionSettingsService');
const enachCollectionAlertService = require('./enachCollectionAlertService');
const easebuzzAutoCollectService = require('../../../services/payment/easebuzzAutoCollectService');

function addWorkingDays(start, days) {
  let d = moment(start).startOf('day');
  let left = days;
  while (left > 0) {
    d = d.add(1, 'day');
    if (d.day() !== 0 && d.day() !== 6) left -= 1;
  }
  return d;
}

async function getCalendar({ from, to } = {}) {
  const start = from || indiaTodayISO();
  const end = to || addCalendarDays(start, 7);
  const rows = await db.queryAll(
    `SELECT DATE(r.due_date) AS due_day,
            COUNT(*) AS customer_count,
            COALESCE(SUM(r.amount), 0) AS total_emi_amount,
            COALESCE(SUM(CASE WHEN r.status = 'paid' THEN r.amount ELSE 0 END), 0) AS collected_amount,
            COALESCE(SUM(CASE WHEN r.status IN ('pending','overdue','under_review') THEN r.amount ELSE 0 END), 0) AS pending_amount,
            SUM(CASE WHEN r.status IN ('pending','overdue','under_review')
                      AND m.status = 'registered' AND m.provider = 'easebuzz' THEN 1 ELSE 0 END) AS eligible_count,
            COALESCE(SUM(CASE WHEN r.status IN ('pending','overdue','under_review')
                      AND m.status = 'registered' AND m.provider = 'easebuzz' THEN r.amount ELSE 0 END), 0) AS eligible_amount,
            SUM(CASE WHEN r.transaction_id LIKE 'EBDR%' AND r.status IN ('pending','overdue','under_review') THEN 1 ELSE 0 END) AS presented_pending_count,
            SUM(CASE WHEN r.status = 'paid' AND r.payment_mode LIKE '%enach%' THEN 1 ELSE 0 END) AS enach_paid_count,
            SUM(CASE WHEN r.transaction_id LIKE 'EBDR%'
                      AND ${enachEligibilityService.FAILED_GATEWAY_SQL}
                      AND r.status IN ('pending','overdue','under_review') THEN 1 ELSE 0 END) AS failed_count
     FROM ${TABLES.REPAYMENTS} r
     INNER JOIN ${TABLES.LOAN_APPLICATIONS} la
       ON la.id = r.loan_application_id AND la.application_status = 'disbursed'
     LEFT JOIN ${TABLES.MANDATE_REGISTRATIONS} m
       ON m.loan_application_id = r.loan_application_id
      AND m.status = 'registered'
      AND m.provider = 'easebuzz'
     WHERE DATE(r.due_date) BETWEEN ? AND ?
     GROUP BY DATE(r.due_date)
     ORDER BY due_day ASC`,
    [start, end]
  );

  return (rows || []).map((row) => ({
    date: row.due_day instanceof Date ? moment(row.due_day).format('YYYY-MM-DD') : String(row.due_day).slice(0, 10),
    customerCount: Number(row.customer_count || 0),
    totalEmiAmount: Number(row.total_emi_amount || 0),
    collectedAmount: Number(row.collected_amount || 0),
    pendingAmount: Number(row.pending_amount || 0),
    eligibleCount: Number(row.eligible_count || 0),
    eligibleAmount: Number(row.eligible_amount || 0),
    presentedPendingCount: Number(row.presented_pending_count || 0),
    enachPaidCount: Number(row.enach_paid_count || 0),
    failedCount: Number(row.failed_count || 0),
  }));
}

function resolveDateRange(range, date) {
  const today = indiaTodayISO();
  if (date) {
    const d = String(date).slice(0, 10);
    return { from: d, to: d, label: d };
  }
  switch (String(range || 'today')) {
    case 'tomorrow': {
      const t = addCalendarDays(today, 1);
      return { from: t, to: t, label: 'tomorrow' };
    }
    case '3d':
      return { from: today, to: addCalendarDays(today, 3), label: '3d' };
    case '7d':
      return { from: today, to: addCalendarDays(today, 7), label: '7d' };
    case 'overdue':
      return { from: null, to: addCalendarDays(today, -1), label: 'overdue' };
    case 'today':
    default:
      return { from: today, to: today, label: 'today' };
  }
}

async function getDues(query = {}) {
  const { from, to, label } = resolveDateRange(query.range, query.date);
  const params = [];
  let where = `la.application_status = 'disbursed'`;

  if (label === 'overdue') {
    where += ` AND DATE(r.due_date) < ? AND r.status IN ('pending','overdue','under_review')`;
    params.push(indiaTodayISO());
  } else {
    where += ` AND DATE(r.due_date) BETWEEN ? AND ?`;
    params.push(from, to);
  }

  if (query.mandateStatus && query.mandateStatus !== 'all') {
    where += ` AND LOWER(COALESCE(m.status,'')) = ?`;
    params.push(String(query.mandateStatus).toLowerCase());
  }

  if (query.collectionStatus === 'presented') {
    where += ` AND r.transaction_id LIKE 'EBDR%' AND r.status IN ('pending','overdue','under_review')`;
  } else if (query.collectionStatus === 'paid') {
    where += ` AND r.status = 'paid'`;
  } else if (query.collectionStatus === 'failed') {
    where += ` AND r.transaction_id LIKE 'EBDR%' AND ${enachEligibilityService.FAILED_GATEWAY_SQL} AND r.status IN ('pending','overdue','under_review')`;
  } else if (query.collectionStatus === 'pending') {
    where += ` AND r.status IN ('pending','overdue','under_review') AND (r.transaction_id IS NULL OR r.transaction_id NOT LIKE 'EBDR%')`;
  }

  if (query.q) {
    const q = `%${String(query.q).trim()}%`;
    where += ` AND (
      la.loan_account_number LIKE ? OR la.lead_id LIKE ? OR CAST(la.id AS CHAR) LIKE ?
      OR up.full_name LIKE ? OR u.mobile LIKE ? OR m.umrn LIKE ? OR r.transaction_id LIKE ?
    )`;
    params.push(q, q, q, q, q, q, q);
  }

  const limit = Math.min(500, Math.max(1, Number(query.limit) || 200));
  params.push(limit);

  const rows = await db.queryAll(
    `SELECT r.id AS repayment_id, r.emi_number, r.amount, r.due_date, r.status AS repayment_status,
            r.transaction_id, r.payment_gateway, r.payment_mode, r.paid_at, r.gateway_response,
            r.penalty_component, r.user_id,
            la.id AS loan_application_id, la.loan_account_number, la.lead_id, la.application_status,
            u.mobile, up.full_name AS customer_name,
            m.status AS mandate_status, m.umrn, m.mandate_amount, m.nach_txn_id
     FROM ${TABLES.REPAYMENTS} r
     INNER JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = r.loan_application_id
     LEFT JOIN ${TABLES.USERS} u ON u.id = r.user_id
     LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = r.user_id
     LEFT JOIN ${TABLES.MANDATE_REGISTRATIONS} m
       ON m.id = (
         SELECT m2.id FROM ${TABLES.MANDATE_REGISTRATIONS} m2
         WHERE m2.loan_application_id = r.loan_application_id
         ORDER BY m2.id DESC LIMIT 1
       )
     WHERE ${where}
     ORDER BY r.due_date ASC, r.id ASC
     LIMIT ?`,
    params
  );

  const settings = await enachCollectionSettingsService.getSettings();
  const evalResults = await enachEligibilityService.evaluateRepaymentEligibilityBatch(rows || [], {
    settings,
  });
  const items = (rows || []).map((row, idx) => {
    const evalResult = evalResults[idx] || {};
    // Do not leak raw gateway_response blob to the client
    const { gateway_response: _gw, ...safeRow } = row;
    return {
      ...safeRow,
      eligible: evalResult.eligible,
      exclusions: evalResult.exclusions,
      debitAmount: evalResult.debitAmount,
      expectedDebitDate: evalResult.expectedDebitDate,
      presentmentStatus: evalResult.presentmentStatus,
      presentmentFailureReason: evalResult.presentmentFailureReason || null,
      presentmentFailureCode: evalResult.presentmentFailureCode || null,
      statusAtBank: evalResult.statusAtBank || null,
      breakdown: evalResult.breakdown,
    };
  });

  return { range: { from, to, label }, count: items.length, items };
}

async function getSummaryKpis() {
  const today = indiaTodayISO();
  const tomorrow = addCalendarDays(today, 1);
  const day7 = addCalendarDays(today, 7);
  const settings = await enachCollectionSettingsService.getSettings();

  const [todayRow, tomorrowRow, weekRow, overdueRow, presentedRow, pendingBankRow, failedRow, manualPaidRow, debitedRow] =
    await Promise.all([
      db.query(
        `SELECT COUNT(*) AS cnt, COALESCE(SUM(amount),0) AS amt FROM ${TABLES.REPAYMENTS} r
         INNER JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = r.loan_application_id AND la.application_status='disbursed'
         WHERE DATE(r.due_date)=? AND r.status IN ('pending','overdue','under_review')`,
        [today]
      ),
      db.query(
        `SELECT COUNT(*) AS cnt, COALESCE(SUM(amount),0) AS amt FROM ${TABLES.REPAYMENTS} r
         INNER JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = r.loan_application_id AND la.application_status='disbursed'
         WHERE DATE(r.due_date)=? AND r.status IN ('pending','overdue','under_review')`,
        [tomorrow]
      ),
      db.query(
        `SELECT COUNT(*) AS cnt, COALESCE(SUM(amount),0) AS amt FROM ${TABLES.REPAYMENTS} r
         INNER JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = r.loan_application_id AND la.application_status='disbursed'
         WHERE DATE(r.due_date) BETWEEN ? AND ? AND r.status IN ('pending','overdue','under_review')`,
        [today, day7]
      ),
      db.query(
        `SELECT COUNT(*) AS cnt, COALESCE(SUM(amount),0) AS amt FROM ${TABLES.REPAYMENTS} r
         INNER JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = r.loan_application_id AND la.application_status='disbursed'
         WHERE DATE(r.due_date) < ? AND r.status IN ('pending','overdue','under_review')`,
        [today]
      ),
      db.query(
        `SELECT COUNT(*) AS cnt FROM ${TABLES.REPAYMENTS} r
         WHERE r.transaction_id LIKE 'EBDR%' AND r.status IN ('pending','overdue','under_review')`
      ),
      db.query(
        `SELECT COUNT(*) AS cnt FROM ${TABLES.REPAYMENTS} r
         WHERE r.transaction_id LIKE 'EBDR%' AND r.status IN ('pending','overdue','under_review')
           AND (r.gateway_response IS NULL OR r.gateway_response NOT LIKE '%\"success\"%')`
      ),
      db.query(
        `SELECT COUNT(*) AS cnt FROM ${TABLES.REPAYMENTS} r
         WHERE r.transaction_id LIKE 'EBDR%' AND r.status IN ('pending','overdue','under_review')
           AND ${enachEligibilityService.FAILED_GATEWAY_SQL}`
      ),
      db.query(
        `SELECT COUNT(*) AS cnt, COALESCE(SUM(amount),0) AS amt FROM ${TABLES.REPAYMENTS} r
         WHERE r.status='paid' AND DATE(r.paid_at)=?
           AND (r.payment_mode IS NULL OR r.payment_mode NOT LIKE '%enach%')`,
        [today]
      ),
      db.query(
        `SELECT COUNT(*) AS cnt, COALESCE(SUM(amount),0) AS amt FROM ${TABLES.REPAYMENTS} r
         WHERE r.status='paid' AND r.payment_mode LIKE '%enach%' AND DATE(COALESCE(r.paid_at, r.verified_at))=?`,
        [today]
      ),
    ]);

  const eligible = await db.query(
    `SELECT COUNT(*) AS cnt, COALESCE(SUM(r.amount),0) AS amt
     FROM ${TABLES.REPAYMENTS} r
     INNER JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = r.loan_application_id AND la.application_status='disbursed'
     INNER JOIN ${TABLES.MANDATE_REGISTRATIONS} m
       ON m.loan_application_id = r.loan_application_id AND m.status='registered' AND m.provider='easebuzz'
     WHERE r.status IN ('pending','overdue','under_review')
       AND (DATE(r.due_date) BETWEEN ? AND ? OR DATE(r.due_date) < ?)
       AND (r.transaction_id IS NULL OR r.transaction_id NOT LIKE 'EBDR%')`,
    [today, day7, today]
  );

  const openAlerts = await enachCollectionAlertService.countOpenAlerts().catch(() => 0);

  return {
    settings: {
      ...settings,
      withinCutoffNow: enachCollectionSettingsService.isWithinCutoffWindow(settings),
      cancelPresentmentSupported: Boolean(
        process.env.EASEBUZZ_PRESENTMENT_CANCEL_PATH ||
          String(process.env.EASEBUZZ_AUTOCOLLECT_MOCK_MODE || '').toLowerCase() === 'true'
      ),
    },
    todayDue: { count: Number(todayRow?.cnt || 0), amount: Number(todayRow?.amt || 0) },
    tomorrowDue: { count: Number(tomorrowRow?.cnt || 0), amount: Number(tomorrowRow?.amt || 0) },
    upcoming7Day: { count: Number(weekRow?.cnt || 0), amount: Number(weekRow?.amt || 0) },
    overdue: { count: Number(overdueRow?.cnt || 0), amount: Number(overdueRow?.amt || 0) },
    eligibleForEnach: { count: Number(eligible?.cnt || 0), amount: Number(eligible?.amt || 0) },
    alreadyPresented: { count: Number(presentedRow?.cnt || 0) },
    pendingBankConfirmation: { count: Number(pendingBankRow?.cnt || 0) },
    failedPresentments: { count: Number(failedRow?.cnt || 0) },
    manuallyCollectedToday: { count: Number(manualPaidRow?.cnt || 0), amount: Number(manualPaidRow?.amt || 0) },
    successfullyDebitedToday: { count: Number(debitedRow?.cnt || 0), amount: Number(debitedRow?.amt || 0) },
    duplicatePaymentAlerts: { count: openAlerts },
    amountAwaitingReconciliation: { count: Number(pendingBankRow?.cnt || 0) },
    timelineNote: {
      presentmentDateRule:
        'Easebuzz presentment_date = EMI due date when due is after today; overdue/due-today uses tomorrow (provider forbids today).',
      selectionRule: `Auto worker selects EMIs due in T+${settings.advance_window_working_days} working days or overdue, only inside IST cutoffs ${settings.cutoff_morning} / ${settings.cutoff_evening} when auto is enabled.`,
      cancelSupported: false,
    },
  };
}

module.exports = {
  getCalendar,
  getDues,
  getSummaryKpis,
  addWorkingDays,
  resolveDateRange,
  resolvePresentmentDate: (...args) => easebuzzAutoCollectService.resolvePresentmentDate(...args),
};
