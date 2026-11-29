/**
 * Matured-only Collection Efficiency.
 * Matured means the repayment due date is on or before the as-on date.
 * CE = cash received, including any fine, divided by the contractual amount due.
 * Share received can exceed 100% when a fine was paid. Still to collect never goes below zero.
 */
const { LOAN_TYPE, DATA_CHECK_OK, DATA_CHECK_ERROR } = require('../config/loanBookConstants');
const { TIMING_VS_DUE } = require('../config/loanBookConstants');
const { round2 } = require('./paymentCalculation');

const CIBIL_BANDS = Object.freeze(['No score (code)', 'No score', 'Below 550', '550-649', '650+']);
const TICKET_BANDS = Object.freeze(['Up to 10k', '10k-20k', '20k-30k', 'Above 30k']);
const LOAN_TYPES = Object.freeze([LOAN_TYPE.FRESH, LOAN_TYPE.REPEAT]);
const DPD_BUCKETS = Object.freeze(['Paid', 'Due today', '1-7', '8-30', '31-60', '61+', 'Not yet due']);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const NOT_YET_DUE_NOTE = "Not yet due amount is the open balance on loans not yet matured (not part of CE).";

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function round1(value) {
  return Math.round((num(value) + Number.EPSILON) * 10) / 10;
}

function percent(part, whole) {
  if (!(num(whole) > 0)) return null;
  return round1((num(part) / num(whole)) * 100);
}

function blankMoney(value) {
  const n = round2(value);
  return n === 0 ? null : n;
}

function formatMonth(ym) {
  const [year, month] = String(ym || '').split('-');
  const name = MONTHS[Number(month) - 1];
  return name && year ? `${name}-${year}` : ym;
}

function formatDay(iso) {
  const [year, month, day] = String(iso || '').split('-');
  const name = MONTHS[Number(month) - 1];
  return name && year && day ? `${day}-${name}-${year}` : iso;
}

function isMatured(loan, asOnDate) {
  return !!loan.repaymentDueDate && loan.repaymentDueDate <= asOnDate;
}

function daysAfterDue(dueDate, asOnDate) {
  const [fy, fm, fd] = dueDate.split('-').map(Number);
  const [ty, tm, td] = asOnDate.split('-').map(Number);
  return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86400000);
}

function ticketBand(sanctioned) {
  const amount = num(sanctioned);
  if (amount <= 10000) return 'Up to 10k';
  if (amount <= 20000) return '10k-20k';
  if (amount <= 30000) return '20k-30k';
  return 'Above 30k';
}

function measures(loan) {
  const due = num(loan.repaymentAmountDue);
  const collected = num(loan.totalReceived);
  const waiver = num(loan.rebateWaiver);
  const onTime = num(loan.receivedOnOrBeforeDue);
  const unpaid = Math.max(0, round2(due - Math.min(collected, due) - waiver));
  return { due, collected, waiver, onTime, unpaid, unpaidLoan: unpaid > 0 ? 1 : 0 };
}

function emptyBucket(label) {
  return {
    label,
    maturedLoans: 0,
    amountDue: 0,
    collectedCapped: 0,
    waiver: 0,
    collectedOnOrBeforeDue: 0,
    unpaidLoans: 0,
    unpaidAmount: 0,
  };
}

function addMatured(bucket, loan) {
  const m = measures(loan);
  bucket.maturedLoans += 1;
  bucket.amountDue += m.due;
  bucket.collectedCapped += m.collected;
  bucket.waiver += m.waiver;
  bucket.collectedOnOrBeforeDue += m.onTime;
  bucket.unpaidLoans += m.unpaidLoan;
  bucket.unpaidAmount += m.unpaid;
}

function presentRow(bucket) {
  if (!bucket.maturedLoans) {
    return {
      label: bucket.label,
      maturedLoans: null,
      amountDue: null,
      collectedCapped: null,
      cePercent: null,
      waiver: null,
      ceInclWaiverPercent: null,
      collectedOnOrBeforeDue: null,
      onTimeCePercent: null,
      unpaidLoans: null,
      unpaidAmount: null,
    };
  }
  const amountDue = round2(bucket.amountDue);
  const collected = round2(bucket.collectedCapped);
  const waiver = round2(bucket.waiver);
  const onTime = round2(bucket.collectedOnOrBeforeDue);
  const unpaidAmount = round2(bucket.unpaidAmount);
  return {
    label: bucket.label,
    maturedLoans: bucket.maturedLoans,
    amountDue,
    collectedCapped: blankMoney(collected),
    cePercent: percent(collected, amountDue) ?? 0,
    waiver: blankMoney(waiver),
    ceInclWaiverPercent: percent(collected + waiver, amountDue) ?? 0,
    collectedOnOrBeforeDue: blankMoney(onTime),
    onTimeCePercent: percent(onTime, amountDue) ?? 0,
    unpaidLoans: bucket.unpaidLoans || null,
    unpaidAmount: blankMoney(unpaidAmount),
  };
}

function section(buckets) {
  const totalBucket = emptyBucket('Total');
  for (const bucket of buckets) {
    if (!bucket.maturedLoans) continue;
    totalBucket.maturedLoans += bucket.maturedLoans;
    totalBucket.amountDue += bucket.amountDue;
    totalBucket.collectedCapped += bucket.collectedCapped;
    totalBucket.waiver += bucket.waiver;
    totalBucket.collectedOnOrBeforeDue += bucket.collectedOnOrBeforeDue;
    totalBucket.unpaidLoans += bucket.unpaidLoans;
    totalBucket.unpaidAmount += bucket.unpaidAmount;
  }
  const total = presentRow(totalBucket);
  if (!totalBucket.maturedLoans) total.maturedLoans = 0;
  return { rows: buckets.map(presentRow), total };
}

function groupBy(loans, asOnDate, keys, labelOf) {
  const map = new Map(keys.map((key) => [key, emptyBucket(labelOf(key))]));
  for (const loan of loans) {
    const key = loan._groupKey;
    if (!map.has(key)) map.set(key, emptyBucket(labelOf(key)));
    if (isMatured(loan, asOnDate)) addMatured(map.get(key), loan);
  }
  return Array.from(map.values());
}

function withKey(loans, keyOf) {
  return loans.map((loan) => ({ ...loan, _groupKey: keyOf(loan) })).filter((loan) => loan._groupKey);
}

function byDueMonth(loans, asOnDate) {
  const keyed = withKey(loans, (loan) => loan.dueMonth);
  const keys = [...new Set(keyed.map((loan) => loan._groupKey))].sort();
  return section(groupBy(keyed, asOnDate, keys, formatMonth));
}

function byDueDate(loans, asOnDate) {
  const keyed = withKey(loans, (loan) => loan.repaymentDueDate);
  const keys = [...new Set(keyed.map((loan) => loan._groupKey))].sort();
  return section(groupBy(keyed, asOnDate, keys, formatDay));
}

function byLoanType(loans, asOnDate) {
  const keyed = loans.map((loan) => ({
    ...loan,
    _groupKey: loan.loanType === LOAN_TYPE.REPEAT ? LOAN_TYPE.REPEAT : LOAN_TYPE.FRESH,
  }));
  return section(groupBy(keyed, asOnDate, LOAN_TYPES, (key) => key));
}

function byDisbMonth(loans, asOnDate) {
  const keyed = withKey(loans, (loan) => loan.disbMonth);
  const keys = [...new Set(keyed.map((loan) => loan._groupKey))].sort();
  return section(groupBy(keyed, asOnDate, keys, formatMonth));
}

function byCibilBand(loans, asOnDate) {
  const keyed = loans.map((loan) => ({ ...loan, _groupKey: loan.cibilBand || 'No score' }));
  return section(groupBy(keyed, asOnDate, CIBIL_BANDS, (key) => key));
}

function byTicketSize(loans, asOnDate) {
  const keyed = loans.map((loan) => ({ ...loan, _groupKey: ticketBand(loan.loanSanctioned) }));
  return section(groupBy(keyed, asOnDate, TICKET_BANDS, (key) => key));
}

function byState(loans, asOnDate) {
  const keyed = loans.map((loan) => ({ ...loan, _groupKey: String(loan.state || '').trim() || 'Unknown' }));
  const keys = [...new Set(keyed.map((loan) => loan._groupKey))].sort((a, b) => a.localeCompare(b));
  return section(groupBy(keyed, asOnDate, keys, (key) => key));
}

function dpdBucket(loans, asOnDate) {
  const buckets = new Map(DPD_BUCKETS.map((label) => [label, { label, loanCount: 0, unpaidAmount: 0 }]));
  let maturedDue = 0;
  for (const loan of loans) {
    if (!loan.repaymentDueDate) continue;
    if (!isMatured(loan, asOnDate)) {
      const open = buckets.get('Not yet due');
      open.loanCount += 1;
      open.unpaidAmount += num(loan.outstanding);
      continue;
    }
    const m = measures(loan);
    maturedDue += m.due;
    if (m.unpaid <= 0) {
      buckets.get('Paid').loanCount += 1;
      continue;
    }
    const dpd = daysAfterDue(loan.repaymentDueDate, asOnDate);
    let label = '61+';
    if (dpd <= 0) label = 'Due today';
    else if (dpd <= 7) label = '1-7';
    else if (dpd <= 30) label = '8-30';
    else if (dpd <= 60) label = '31-60';
    const bucket = buckets.get(label);
    bucket.loanCount += 1;
    bucket.unpaidAmount += m.unpaid;
  }
  const rows = DPD_BUCKETS.map((label) => {
    const bucket = buckets.get(label);
    if (label === 'Paid' || label === 'Not yet due') {
      return {
        label,
        loanCount: bucket.loanCount,
        unpaidAmount: blankMoney(bucket.unpaidAmount),
        percentOfMaturedDue: null,
      };
    }
    return {
      label,
      loanCount: bucket.loanCount,
      unpaidAmount: blankMoney(bucket.unpaidAmount),
      percentOfMaturedDue: bucket.loanCount === 0 ? 0 : (percent(bucket.unpaidAmount, maturedDue) ?? 0),
    };
  });
  return { rows, note: NOT_YET_DUE_NOTE, maturedAmountDue: round2(maturedDue) };
}

function buildMaturedReport(loans, asOnDate) {
  return {
    byDueMonth: byDueMonth(loans, asOnDate),
    byDueDate: byDueDate(loans, asOnDate),
    byLoanType: byLoanType(loans, asOnDate),
    byDisbMonth: byDisbMonth(loans, asOnDate),
    byCibilBand: byCibilBand(loans, asOnDate),
    byTicketSize: byTicketSize(loans, asOnDate),
    byState: byState(loans, asOnDate),
    dpd: dpdBucket(loans, asOnDate),
  };
}

function sameText(a, b) {
  return String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
}

function applyCeFilters(loans, filters = {}) {
  return loans.filter((loan) => {
    if (filters.fromDueMonth && (!loan.dueMonth || loan.dueMonth < filters.fromDueMonth)) return false;
    if (filters.toDueMonth && (!loan.dueMonth || loan.dueMonth > filters.toDueMonth)) return false;
    if (filters.fromDisbMonth && (!loan.disbMonth || loan.disbMonth < filters.fromDisbMonth)) return false;
    if (filters.toDisbMonth && (!loan.disbMonth || loan.disbMonth > filters.toDisbMonth)) return false;
    if (filters.loanType && !sameText(loan.loanType, filters.loanType)) return false;
    if (filters.cibilBand && loan.cibilBand !== filters.cibilBand) return false;
    if (filters.ticketBand && ticketBand(loan.loanSanctioned) !== filters.ticketBand) return false;
    if (filters.state && !sameText(loan.state, filters.state)) return false;
    if (filters.loanAccount && !sameText(loan.loanAccount, filters.loanAccount)) return false;
    if (filters.cmId && !sameText(loan.cmId, filters.cmId)) return false;
    return true;
  });
}

function emptyPaymentMonth(month) {
  return {
    month,
    receiptCount: 0,
    totalReceived: 0,
    beforeDueAmount: 0,
    onDueAmount: 0,
    afterDueAmount: 0,
    percentOnOrBeforeDue: null,
    check: 0,
    checkStatus: DATA_CHECK_OK,
  };
}

/** Valid receipts grouped by the month of the payment date. Kept for the payment-month route. */
function paymentMonthCollections(payments) {
  const months = new Map();
  const get = (month) => {
    if (!months.has(month)) months.set(month, emptyPaymentMonth(month));
    return months.get(month);
  };

  for (const payment of payments) {
    if (!payment.paymentMonth) continue;
    const row = get(payment.paymentMonth);
    const amount = num(payment.amountReceived);
    row.receiptCount += 1;
    row.totalReceived += amount;
    if (payment.timingVsDue === TIMING_VS_DUE.BEFORE) row.beforeDueAmount += amount;
    else if (payment.timingVsDue === TIMING_VS_DUE.ON) row.onDueAmount += amount;
    else if (payment.timingVsDue === TIMING_VS_DUE.AFTER) row.afterDueAmount += amount;
  }

  return Array.from(months.values())
    .map((row) => {
      row.totalReceived = round2(row.totalReceived);
      row.beforeDueAmount = round2(row.beforeDueAmount);
      row.onDueAmount = round2(row.onDueAmount);
      row.afterDueAmount = round2(row.afterDueAmount);
      const whole = row.totalReceived;
      row.percentOnOrBeforeDue = whole > 0 ? round2(((row.beforeDueAmount + row.onDueAmount) / whole) * 100) : null;
      row.check = round2(row.totalReceived - (row.beforeDueAmount + row.onDueAmount + row.afterDueAmount));
      row.checkStatus = row.check === 0 ? DATA_CHECK_OK : DATA_CHECK_ERROR;
      return row;
    })
    .sort((a, b) => a.month.localeCompare(b.month));
}

function eachMonth(fromMonth, toMonth) {
  if (!fromMonth || !toMonth || fromMonth > toMonth) return [];
  const out = [];
  let [year, month] = fromMonth.split('-').map(Number);
  const [endYear, endMonth] = toMonth.split('-').map(Number);
  while (year < endYear || (year === endYear && month <= endMonth)) {
    out.push(`${year}-${String(month).padStart(2, '0')}`);
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
    if (out.length > 240) break;
  }
  return out;
}

function filterMonths(rows, fromMonth, toMonth, blankRow) {
  const inRange = (month) => (!fromMonth || month >= fromMonth) && (!toMonth || month <= toMonth);
  const kept = rows.filter((row) => inRange(row.month || row.dueMonth || row.disbMonth));
  if (!fromMonth || !toMonth) return kept;
  const keyOf = (row) => row.month || row.dueMonth || row.disbMonth;
  const byMonth = new Map(kept.map((row) => [keyOf(row), row]));
  return eachMonth(fromMonth, toMonth).map((month) => byMonth.get(month) || blankRow(month));
}

module.exports = {
  CIBIL_BANDS,
  TICKET_BANDS,
  buildMaturedReport,
  applyCeFilters,
  paymentMonthCollections,
  filterMonths,
  isMatured,
  ticketBand,
  emptyPaymentMonth,
  formatMonth,
  formatDay,
};
