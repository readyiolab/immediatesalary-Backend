/**
 * Loan Book MIS calculation engine.
 *
 * Pure functions only (no DB, no clock). Every consumer — list API, detail,
 * summary, DPD summary, monthly MIS and CSV/XLSX export — derives its numbers
 * from computeLoanBookRow, so totals always reconcile with the Loan Book.
 */
const {
  SYSTEM_CLOSED_STATUSES,
  LOAN_STATUS,
  CLOSURE_TYPE,
  LOAN_TYPE,
  DPD_BUCKETS,
  DPD_BUCKET_CLOSED,
  DPD_BUCKET_CURRENT,
  ALL_DPD_BUCKETS,
  DATA_CHECK_OK,
  DATA_CHECK_ERROR,
  DATA_CHECK_CODES,
} = require('../config/loanBookConstants');

const PAN_PATTERN = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const DAY_MS = 24 * 60 * 60 * 1000;

function num(value) {
  if (value === null || value === undefined || value === '') return 0;
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function numOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function positiveCibilScore(value) {
  const n = numOrNull(value);
  return n != null && n > 0 ? n : null;
}

/** Bureau row with a blank or non-positive score is a code, not a missing report. */
function cibilBandFor(value, reportFound) {
  const score = numOrNull(value);
  const hasReport = Number(reportFound) === 1 || (score != null && score > 0);
  if (!hasReport) return 'No score';
  if (score == null || score <= 0) return 'No score (code)';
  if (score < 550) return 'Below 550';
  if (score < 650) return '550-649';
  return '650+';
}

function round2(value) {
  return Math.round((num(value) + Number.EPSILON) * 100) / 100;
}

function round6(value) {
  return Math.round(num(value) * 1e6) / 1e6;
}

function isoDate(value) {
  if (!value) return null;
  const s = String(value).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

/** Whole days from `from` to `to` (both YYYY-MM-DD). */
function daysBetween(from, to) {
  const [fy, fm, fd] = from.split('-').map(Number);
  const [ty, tm, td] = to.split('-').map(Number);
  return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / DAY_MS);
}

function titleCase(value) {
  if (!value) return null;
  return String(value)
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function dpdBucketFor(dpd, isClosed) {
  if (isClosed) return DPD_BUCKET_CLOSED;
  if (dpd === null) return null;
  if (dpd <= 0) return DPD_BUCKET_CURRENT;
  const bucket = DPD_BUCKETS.find((b) => dpd >= b.min && dpd <= b.max);
  return bucket ? bucket.label : null;
}

/**
 * Compute every Loan Book MIS field for one loan.
 * @param {object} raw Row from loanBookQuery.fetchLoanRows
 * @param {string} asOnDate YYYY-MM-DD — required, never defaulted here
 */
function computeLoanBookRow(raw, asOnDate) {
  if (!isoDate(asOnDate)) throw new Error('computeLoanBookRow requires asOnDate (YYYY-MM-DD)');

  const disbursalDate = isoDate(raw.disbursalDate);
  const repaymentDueDate = isoDate(raw.repaymentDueDate);
  const lastPaymentDate = isoDate(raw.lastPaymentDate);
  const closedAt = isoDate(raw.closedAt);

  const repaymentAmountDue = round2(raw.repaymentAmountDue);
  const totalReceived = round2(raw.totalReceived);
  const hasSettlement = num(raw.hasSettlement) > 0;
  const hasPrepayment = num(raw.hasPrepayment) > 0;

  const systemClosedAsOn =
    SYSTEM_CLOSED_STATUSES.includes(String(raw.systemStatus || '').toLowerCase()) &&
    !!closedAt &&
    closedAt <= asOnDate;

  const rebateWaiver = systemClosedAsOn ? Math.max(0, round2(repaymentAmountDue - totalReceived)) : 0;
  const outstanding = Math.max(0, round2(repaymentAmountDue - totalReceived - rebateWaiver));
  const excessReceived = Math.max(0, round2(totalReceived - repaymentAmountDue));

  const isClosed =
    repaymentAmountDue > 0
      ? totalReceived + rebateWaiver >= repaymentAmountDue
      : systemClosedAsOn;
  const closedFlag = isClosed ? 1 : 0;

  let status;
  if (isClosed) status = LOAN_STATUS.CLOSED;
  else if (repaymentDueDate && asOnDate > repaymentDueDate) status = LOAN_STATUS.OVERDUE;
  else status = LOAN_STATUS.ACTIVE;

  const paidBeforeDue = !!(lastPaymentDate && repaymentDueDate && lastPaymentDate < repaymentDueDate);
  let closureType = null;
  if (isClosed) {
    if (hasSettlement) closureType = CLOSURE_TYPE.SETTLEMENT;
    else if (hasPrepayment || paidBeforeDue) closureType = CLOSURE_TYPE.PRE_CLOSED;
    else if (totalReceived <= 0) closureType = CLOSURE_TYPE.OTHER;
    else if (rebateWaiver <= 0) closureType = CLOSURE_TYPE.REGULAR;
    else closureType = CLOSURE_TYPE.WAIVER;
  }

  const dpd = isClosed ? 0 : repaymentDueDate ? Math.max(0, daysBetween(repaymentDueDate, asOnDate)) : null;
  const loanCycle = numOrNull(raw.storedLoanCycle) || numOrNull(raw.computedLoanCycle) || null;

  const row = {
    loanId: raw.loanId,
    userId: raw.userId ?? null,
    cmId: raw.cmId || null,
    loanAccount: raw.loanAccount || null,
    leadId: raw.leadId || null,
    loanType: loanCycle && loanCycle > 1 ? LOAN_TYPE.REPEAT : LOAN_TYPE.FRESH,
    leadSource: raw.leadSource || null,
    cmName: raw.cmName || null,
    gender: titleCase(raw.gender),
    panNo: raw.panNo ? String(raw.panNo).toUpperCase() : null,
    loginDate: isoDate(raw.loginDate),
    city: raw.city || null,
    state: raw.state || null,
    employerName: raw.employerName || null,
    cibilScore: positiveCibilScore(raw.cibilScore),
    cibilBand: cibilBandFor(raw.cibilScore, raw.cibilReportFound),
    monthlyIncome: numOrNull(raw.monthlyIncome),
    loanSanctioned: numOrNull(raw.loanSanctioned),
    sanctionDate: isoDate(raw.sanctionDate),
    disbursalDate,
    netDisbAmount: numOrNull(raw.netDisbAmount),
    pfDeduction: numOrNull(raw.pfDeduction),
    gstAmount: numOrNull(raw.gstAmount),
    roiPerDay: raw.roiPercentPerDay == null ? null : round6(num(raw.roiPercentPerDay) / 100),
    pfPercentage: raw.pfPercent == null ? null : round6(num(raw.pfPercent) / 100),
    repaymentAmountDue,
    tenureDays: numOrNull(raw.tenureDays),
    repaymentDueDate,
    aarshLoanNumber: raw.aarshLoanNumber || null,

    loanCycle,
    disbMonth: disbursalDate ? disbursalDate.slice(0, 7) : null,
    dueMonth: repaymentDueDate ? repaymentDueDate.slice(0, 7) : null,

    totalReceived,
    lastPaymentDate,
    receivedOnOrBeforeDue: round2(raw.receivedOnOrBeforeDue),
    receivedAfterDue: round2(raw.receivedAfterDue),

    closedFlag,
    rebateWaiver,
    outstanding,
    excessReceived,

    status,
    closureType,
    maturedResolved: isClosed ? 1 : 0,

    dpd,
    dpdBucket: dpdBucketFor(dpd, isClosed),

    systemStatus: raw.systemStatus || null,
  };

  const validation = validateLoanBookRow(row, {
    lanCount: num(raw.lanCount),
    unmappedReceiptCount: num(raw.unmappedReceiptCount),
    invalidReceiptCount: num(raw.invalidReceiptCount),
    hasSettlement,
    hasPrepayment,
    paidBeforeDue,
  });
  row.dataCheck = validation.dataCheck;
  row.dataCheckErrors = validation.errors;
  return row;
}

/**
 * Data-quality checks for a computed row.
 * @returns {{ dataCheck: 'OK'|'ERROR', errors: Array<{ code: string, message: string }> }}
 */
function validateLoanBookRow(row, context = {}) {
  const errors = [];
  const add = (code) => errors.push({ code, message: DATA_CHECK_CODES[code] });

  if (!row.cmId) add('MISSING_CM_ID');
  if (!row.loanAccount) add('MISSING_LOAN_ACCOUNT');
  if (!row.userId || !row.cmName) add('MISSING_CUSTOMER');
  if (!row.panNo) add('MISSING_PAN');
  else if (!PAN_PATTERN.test(row.panNo)) add('INVALID_PAN');
  if (!row.disbursalDate) add('MISSING_DISBURSAL_DATE');
  if (!row.repaymentDueDate) add('MISSING_DUE_DATE');
  if (!(num(row.loanSanctioned) > 0)) add('INVALID_LOAN_AMOUNT');
  if (!(num(row.repaymentAmountDue) > 0)) add('INVALID_REPAYMENT_AMOUNT');
  if (!(num(row.tenureDays) > 0)) add('INVALID_TENURE');
  if (!(num(row.roiPerDay) > 0)) add('INVALID_ROI');
  if (num(context.lanCount) > 1) add('DUPLICATE_LAN');
  if (num(context.unmappedReceiptCount) > 0) add('PAYMENT_MAPPING_ERROR');
  if (num(context.invalidReceiptCount) > 0) add('INVALID_PAYMENT_AMOUNT');
  if (num(row.outstanding) < 0) add('NEGATIVE_OUTSTANDING');
  if (row.closedFlag === 1 && !SYSTEM_CLOSED_STATUSES.includes(String(row.systemStatus || '').toLowerCase())) {
    add('SYSTEM_STATUS_MISMATCH');
  }
  if (row.rebateWaiver > 0 && !context.hasSettlement && !context.hasPrepayment && !context.paidBeforeDue) {
    add('UNEXPLAINED_WAIVER');
  }

  return { dataCheck: errors.length ? DATA_CHECK_ERROR : DATA_CHECK_OK, errors };
}

/** Flat Data Check text for exports: "OK" or the error messages joined. */
function dataCheckText(row) {
  if (!row.dataCheckErrors || row.dataCheckErrors.length === 0) return DATA_CHECK_OK;
  return row.dataCheckErrors.map((e) => e.message).join('; ');
}

function sumBy(rows, key) {
  return round2(rows.reduce((acc, r) => acc + num(r[key]), 0));
}

/** Portfolio totals. Every figure is a straight sum/count over the rows. */
function summarize(rows) {
  const count = (pred) => rows.filter(pred).length;
  const totalRepaymentDue = sumBy(rows, 'repaymentAmountDue');
  const totalReceived = sumBy(rows, 'totalReceived');
  const totalRebateWaiver = sumBy(rows, 'rebateWaiver');
  return {
    totalLoans: rows.length,
    freshLoans: count((r) => r.loanType === LOAN_TYPE.FRESH),
    repeatLoans: count((r) => r.loanType === LOAN_TYPE.REPEAT),
    totalSanctioned: sumBy(rows, 'loanSanctioned'),
    totalDisbursed: sumBy(rows, 'netDisbAmount'),
    totalRepaymentDue,
    totalReceived,
    totalOutstanding: sumBy(rows, 'outstanding'),
    totalRebateWaiver,
    totalExcessReceived: sumBy(rows, 'excessReceived'),
    receivedOnOrBeforeDue: sumBy(rows, 'receivedOnOrBeforeDue'),
    receivedAfterDue: sumBy(rows, 'receivedAfterDue'),
    closedLoans: count((r) => r.status === LOAN_STATUS.CLOSED),
    activeLoans: count((r) => r.status === LOAN_STATUS.ACTIVE),
    overdueLoans: count((r) => r.status === LOAN_STATUS.OVERDUE),
    preClosedLoans: count((r) => r.closureType === CLOSURE_TYPE.PRE_CLOSED),
    settledLoans: count((r) => r.closureType === CLOSURE_TYPE.SETTLEMENT),
    collectionPercent: totalRepaymentDue > 0
      ? round2(((totalReceived + totalRebateWaiver) / totalRepaymentDue) * 100)
      : 0,
    dataCheckErrors: count((r) => r.dataCheck !== DATA_CHECK_OK),
  };
}

/** Loan count and outstanding per DPD bucket; every configured bucket is present. */
function dpdSummary(rows) {
  const map = new Map(ALL_DPD_BUCKETS.map((b) => [b, { bucket: b, loanCount: 0, outstanding: 0 }]));
  for (const r of rows) {
    const entry = map.get(r.dpdBucket);
    if (!entry) continue;
    entry.loanCount += 1;
    entry.outstanding = round2(entry.outstanding + num(r.outstanding));
  }
  return Array.from(map.values());
}

function emptyMonth(month) {
  return {
    month,
    disbursedLoans: 0,
    disbursedAmount: 0,
    repaymentDue: 0,
    totalCollection: 0,
    collectionOnOrBeforeDue: 0,
    collectionAfterDue: 0,
    outstanding: 0,
    closedLoans: 0,
    overdueLoans: 0,
  };
}

/**
 * Monthly MIS.
 * Disbursal metrics are keyed by disbursal month, due/outstanding/closure/overdue
 * by due month, and collections by receipt month (only for loans in `rows`).
 */
function monthly(rows, receiptsByMonth = []) {
  const months = new Map();
  const get = (m) => {
    if (!months.has(m)) months.set(m, emptyMonth(m));
    return months.get(m);
  };

  for (const r of rows) {
    if (r.disbMonth) {
      const m = get(r.disbMonth);
      m.disbursedLoans += 1;
      m.disbursedAmount = round2(m.disbursedAmount + num(r.netDisbAmount));
    }
    if (r.dueMonth) {
      const m = get(r.dueMonth);
      m.repaymentDue = round2(m.repaymentDue + num(r.repaymentAmountDue));
      m.outstanding = round2(m.outstanding + num(r.outstanding));
      if (r.status === LOAN_STATUS.CLOSED) m.closedLoans += 1;
      if (r.status === LOAN_STATUS.OVERDUE) m.overdueLoans += 1;
    }
  }

  const loanIds = new Set(rows.map((r) => r.loanId));
  for (const rc of receiptsByMonth) {
    if (!rc.month || !loanIds.has(rc.loanId)) continue;
    const m = get(rc.month);
    m.totalCollection = round2(m.totalCollection + num(rc.totalCollection));
    m.collectionOnOrBeforeDue = round2(m.collectionOnOrBeforeDue + num(rc.collectionOnOrBeforeDue));
    m.collectionAfterDue = round2(m.collectionAfterDue + num(rc.collectionAfterDue));
  }

  return Array.from(months.values()).sort((a, b) => a.month.localeCompare(b.month));
}

module.exports = {
  computeLoanBookRow,
  validateLoanBookRow,
  dataCheckText,
  summarize,
  dpdSummary,
  monthly,
  daysBetween,
  dpdBucketFor,
};
