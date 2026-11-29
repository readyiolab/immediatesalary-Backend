/**
 * Payments Ledger calculation. Pure functions, no DB and no clock.
 *
 * Loan Book receipt totals and Payments Ledger rows are both produced here, so
 * a loan's total_received is always the sum of its valid ledger rows.
 */
const { daysBetween } = require('./loanBookCalculation');
const {
  CLOSURE_TYPE,
  PAYMENT_TYPE,
  TIMING_VS_DUE,
  DATA_CHECK_OK,
  DATA_CHECK_ERROR,
  PAYMENT_DATA_CHECK_CODES,
} = require('../config/loanBookConstants');

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function num(value) {
  if (value === null || value === undefined || value === '') return 0;
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function round2(value) {
  return Math.round((num(value) + Number.EPSILON) * 100) / 100;
}

function isoDate(value) {
  if (!value) return null;
  const s = String(value).slice(0, 10);
  return DATE_RE.test(s) ? s : null;
}

function isValidLine(line) {
  return Number(line.isValid) !== 0;
}

function moneyText(value) {
  const v = round2(value);
  return Number.isInteger(v) ? String(v) : v.toFixed(2);
}

/** Before due date / On due date / After due date. Null when either date is missing. */
function timingVsDue(paymentDate, dueDate) {
  const pay = isoDate(paymentDate);
  const due = isoDate(dueDate);
  if (!pay || !due) return null;
  if (pay < due) return TIMING_VS_DUE.BEFORE;
  if (pay > due) return TIMING_VS_DUE.AFTER;
  return TIMING_VS_DUE.ON;
}

/** Payment date minus due date. Negative is early, zero is on the due date, positive is late. */
function daysVsDue(paymentDate, dueDate) {
  const pay = isoDate(paymentDate);
  const due = isoDate(dueDate);
  if (!pay || !due) return null;
  return daysBetween(due, pay);
}

/**
 * Receipt totals for one loan, from valid lines only.
 * Invalid-status rows are excluded. Non-positive amounts are counted, not summed.
 * A date that fell back to the ledger posting date still counts (and fails validation later).
 */
function aggregateReceipts(lines, dueDate) {
  const due = isoDate(dueDate);
  let total = 0;
  let onOrBefore = 0;
  let after = 0;
  let last = null;
  let unmapped = 0;
  let invalidAmount = 0;

  for (const line of lines) {
    if (!isValidLine(line)) continue;
    const amount = line.amount === null || line.amount === undefined || line.amount === '' ? null : num(line.amount);
    if (amount === null || !(amount > 0)) {
      invalidAmount += 1;
      continue;
    }
    total += amount;
    if (Number(line.unmapped) > 0) unmapped += 1;
    const pay = isoDate(line.paymentDate);
    if (due && pay) {
      if (pay <= due) onOrBefore += amount;
      else after += amount;
    }
    if (pay && (!last || pay > last)) last = pay;
  }

  return {
    totalReceived: round2(total),
    lastPaymentDate: last,
    receivedOnOrBeforeDue: round2(onOrBefore),
    receivedAfterDue: round2(after),
    unmappedReceiptCount: unmapped,
    invalidReceiptCount: invalidAmount,
  };
}

function closureRemark(loan) {
  const rebate = round2(loan.rebateWaiver);
  const excess = round2(loan.excessReceived);
  if (loan.closureType === CLOSURE_TYPE.SETTLEMENT) {
    return rebate > 0 ? `Settlement; Rs ${moneyText(rebate)} waiver` : 'Settlement';
  }
  if (loan.closureType === CLOSURE_TYPE.PRE_CLOSED) {
    return rebate > 0 ? `Pre-closure; Rs ${moneyText(rebate)} interest rebate` : 'Pre-closure';
  }
  if (loan.closureType === CLOSURE_TYPE.WAIVER) {
    return rebate > 0 ? `Waiver; Rs ${moneyText(rebate)}` : 'Waiver';
  }
  if (excess > 0) return `Closure; excess Rs ${moneyText(excess)}`;
  return 'Closure';
}

function joinRemarks(sourceRemarks, note) {
  const parts = [sourceRemarks, note].map((s) => (s == null ? '' : String(s).trim())).filter(Boolean);
  return parts.length ? parts.join('; ') : null;
}

/**
 * Classify every receipt of one loan.
 * The first valid receipt that, together with the approved rebate/waiver, covers
 * the amount due is Closure. Earlier receipts stay Part Payment. The rebate is
 * never added to the amount. Receipts after that point are Part Payment and
 * carry PAYMENT_AFTER_CLOSURE. Invalid-status receipts are excluded.
 *
 * @returns {{ payments: object[], excluded: object[] }}
 */
function classifyLoanPayments(loan, lines) {
  const due = round2(loan.repaymentAmountDue);
  const rebate = loan.closedFlag === 1 ? round2(loan.rebateWaiver) : 0;
  const sorted = [...lines].sort((a, b) => {
    const da = isoDate(a.paymentDate) || '';
    const db = isoDate(b.paymentDate) || '';
    if (da !== db) return da < db ? -1 : 1;
    return Number(a.ledgerId) - Number(b.ledgerId);
  });

  const payments = [];
  const excluded = [];
  let cumulative = 0;
  let closureMarked = false;

  for (const line of sorted) {
    const base = buildPayment(loan, line);
    if (!isValidLine(line)) {
      base.paymentType = PAYMENT_TYPE.PART_PAYMENT;
      base.excluded = true;
      excluded.push(base);
      continue;
    }

    const amount = round2(line.amount);
    const counts = amount > 0;
    if (counts) cumulative = round2(cumulative + amount);

    let paymentType = PAYMENT_TYPE.PART_PAYMENT;
    let afterClosure = false;
    if (loan.closedFlag === 1 && counts) {
      if (!closureMarked && cumulative + rebate >= due && due > 0) {
        paymentType = PAYMENT_TYPE.CLOSURE;
        closureMarked = true;
        base.remarks = joinRemarks(base.remarks, closureRemark(loan));
      } else if (closureMarked) {
        afterClosure = true;
      }
    }
    base.paymentType = paymentType;
    base.afterClosure = afterClosure;
    base.excluded = false;
    payments.push(base);
  }

  return { payments, excluded };
}

function buildPayment(loan, line) {
  const paymentDate = isoDate(line.paymentDate);
  const dueDate = isoDate(line.dueDate) || isoDate(loan.repaymentDueDate);
  return {
    ledgerId: line.ledgerId,
    loanId: loan.loanId,
    paymentDate,
    loanAccount: line.loanAccount || loan.loanAccount || null,
    amountReceived: line.amount === null || line.amount === undefined || line.amount === '' ? null : round2(line.amount),
    utrRefNo: line.referenceNo ? String(line.referenceNo).trim() : null,
    paymentType: PAYMENT_TYPE.PART_PAYMENT,
    remarks: line.sourceRemarks ? String(line.sourceRemarks).trim() : null,
    customerName: line.customerName || loan.cmName || null,
    cmId: line.cmId || loan.cmId || null,
    dueDate,
    paymentMonth: paymentDate ? paymentDate.slice(0, 7) : null,
    timingVsDue: timingVsDue(paymentDate, dueDate),
    daysVsDue: daysVsDue(paymentDate, dueDate),
    sourceStatus: line.sourceStatus || null,
    isValid: isValidLine(line),
    dateFromSource: Number(line.dateFromSource) !== 0,
    unmapped: Number(line.unmapped) > 0,
    paymentMode: line.paymentMode || null,
    transactionId: line.transactionId || null,
    entryType: line.entryType || null,
    sourceType: line.sourceType || null,
    sourceId: line.sourceId == null || line.sourceId === '' ? null : Number(line.sourceId),
    afterClosure: false,
    excluded: false,
  };
}

function validatePayment(payment, context = {}) {
  const errors = [];
  const add = (code) => errors.push({ code, message: PAYMENT_DATA_CHECK_CODES[code] });

  if (!payment.loanAccount) add('MISSING_LOAN_ACCOUNT');
  if (!payment.loanId || payment.unmapped || context.loanMissing) add('INVALID_LOAN');
  if (!payment.dateFromSource || !payment.paymentDate) add('MISSING_PAYMENT_DATE');
  else if (!DATE_RE.test(payment.paymentDate)) add('INVALID_PAYMENT_DATE');
  if (payment.amountReceived === null) add('MISSING_AMOUNT');
  else if (!(payment.amountReceived > 0)) add('NON_POSITIVE_AMOUNT');
  if (payment.utrRefNo && context.duplicateReference) add('DUPLICATE_REFERENCE');
  if (payment.afterClosure) add('PAYMENT_AFTER_CLOSURE');
  if (!payment.isValid) add('INVALID_PAYMENT_STATUS');

  return { dataCheck: errors.length ? DATA_CHECK_ERROR : DATA_CHECK_OK, errors };
}

/** Attach validation. `referenceCounts` maps a trimmed UTR to how many payments use it. */
function applyPaymentValidation(payments, referenceCounts) {
  return payments.map((payment) => {
    const validation = validatePayment(payment, {
      duplicateReference: payment.utrRefNo && (referenceCounts.get(payment.utrRefNo) || 0) > 1,
    });
    return { ...payment, dataCheck: validation.dataCheck, dataCheckErrors: validation.errors };
  });
}

function referenceCountsOf(payments) {
  const counts = new Map();
  for (const payment of payments) {
    if (!payment.utrRefNo) continue;
    counts.set(payment.utrRefNo, (counts.get(payment.utrRefNo) || 0) + 1);
  }
  return counts;
}

function summarizePayments(payments) {
  const sum = (rows) => round2(rows.reduce((acc, p) => acc + num(p.amountReceived), 0));
  const ofType = (type) => payments.filter((p) => p.paymentType === type);
  const ofTiming = (timing) => payments.filter((p) => p.timingVsDue === timing);
  const part = ofType(PAYMENT_TYPE.PART_PAYMENT);
  const closure = ofType(PAYMENT_TYPE.CLOSURE);
  const before = ofTiming(TIMING_VS_DUE.BEFORE);
  const on = ofTiming(TIMING_VS_DUE.ON);
  const after = ofTiming(TIMING_VS_DUE.AFTER);
  return {
    totalReceipts: payments.length,
    totalAmountReceived: sum(payments),
    partPaymentCount: part.length,
    partPaymentAmount: sum(part),
    closureCount: closure.length,
    closureAmount: sum(closure),
    beforeDueCount: before.length,
    beforeDueAmount: sum(before),
    onDueCount: on.length,
    onDueAmount: sum(on),
    afterDueCount: after.length,
    afterDueAmount: sum(after),
  };
}

function monthlyPayments(payments) {
  const months = new Map();
  for (const payment of payments) {
    if (!payment.paymentMonth) continue;
    if (!months.has(payment.paymentMonth)) {
      months.set(payment.paymentMonth, {
        month: payment.paymentMonth,
        receiptCount: 0,
        totalAmountReceived: 0,
        partPaymentCount: 0,
        partPaymentAmount: 0,
        closureCount: 0,
        closureAmount: 0,
        beforeDueAmount: 0,
        onDueAmount: 0,
        afterDueAmount: 0,
      });
    }
    const row = months.get(payment.paymentMonth);
    const amount = num(payment.amountReceived);
    row.receiptCount += 1;
    row.totalAmountReceived = round2(row.totalAmountReceived + amount);
    if (payment.paymentType === PAYMENT_TYPE.CLOSURE) {
      row.closureCount += 1;
      row.closureAmount = round2(row.closureAmount + amount);
    } else {
      row.partPaymentCount += 1;
      row.partPaymentAmount = round2(row.partPaymentAmount + amount);
    }
    if (payment.timingVsDue === TIMING_VS_DUE.BEFORE) row.beforeDueAmount = round2(row.beforeDueAmount + amount);
    else if (payment.timingVsDue === TIMING_VS_DUE.ON) row.onDueAmount = round2(row.onDueAmount + amount);
    else if (payment.timingVsDue === TIMING_VS_DUE.AFTER) row.afterDueAmount = round2(row.afterDueAmount + amount);
  }
  return Array.from(months.values()).sort((a, b) => a.month.localeCompare(b.month));
}

module.exports = {
  aggregateReceipts,
  timingVsDue,
  daysVsDue,
  classifyLoanPayments,
  validatePayment,
  applyPaymentValidation,
  referenceCountsOf,
  summarizePayments,
  monthlyPayments,
  round2,
};
