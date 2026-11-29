const moment = require('moment');
const db = require('../../../../config/database');
const TABLES = require('../../../../config/tables');
const { resolveLoanAccountViewConfig } = require('../../../loan/utils/loanAccountViewConfig');
const { parseFeeBreakdown } = require('../../../../utils/loan/feeBreakdownUtils');
const { publicLoanRef } = require('../../../../utils/identity/customerIdentity');
const {
  num,
  round2: formatInr,
  resolveDailyRatePercent,
  computeEarlySettlementTillToday,
  computeBalanceAfterPartPayments,
  computePayableAsOfToday,
} = require('./earlySettlementUtils');

const formatDateDisplay = (value) => {
  if (!value) return null;
  const m = moment(value);
  return m.isValid() ? m.format('DD-MM-YYYY') : null;
};

const formatDateLong = (value) => {
  if (!value) return null;
  const m = moment(value);
  return m.isValid() ? m.format('DD MMM YYYY') : null;
};

/**
 * Allocate how much of a paid EMI reduces principal when components are missing.
 */
function paidPrincipalPortion(emi, remainingPrincipal) {
  const explicit = num(emi.principal_component);
  if (explicit > 0) return Math.min(explicit, remainingPrincipal);
  const interestPart = num(emi.interest_component);
  const amount = num(emi.amount);
  if (interestPart > 0) {
    return Math.min(Math.max(0, amount - interestPart), remainingPrincipal);
  }
  // No split stored: apply payment to principal first, capped at remaining principal
  return Math.min(amount, remainingPrincipal);
}

const PAYMENT_TYPE_LABELS = {
  prepayment: 'Prepayment',
  full_payment: 'Full payment',
  part_payment: 'Part payment',
  settlement: 'Settlement',
  penalty_waiver_close: 'Closed Without Full Penalty',
};

/**
 * Latest approved collection punch type per repayment id.
 * @returns {Promise<Map<number, string>>}
 */
async function loadPaymentTypesByRepayment(applicationId) {
  const map = new Map();
  try {
    const rows = await db.queryAll(
      `SELECT repayment_id, collection_type
       FROM ${TABLES.COLLECTION_PUNCHES}
       WHERE loan_application_id = ? AND status = 'approved'
       ORDER BY approved_at ASC, id ASC`,
      [applicationId]
    );
    for (const row of rows || []) {
      if (row.repayment_id != null && row.collection_type) {
        map.set(Number(row.repayment_id), String(row.collection_type));
      }
    }
  } catch (err) {
    console.warn('[LoanAccountView] Payment type lookup failed:', err.message);
  }
  return map;
}

function resolvePaymentType(emi, paymentTypes) {
  const fromPunch = paymentTypes?.get(Number(emi.id));
  if (fromPunch && PAYMENT_TYPE_LABELS[fromPunch]) return fromPunch;
  if (String(emi.payment_mode || '').toLowerCase() === 'part_payment') return 'part_payment';
  return null;
}

function paymentTypeLabel(type) {
  return PAYMENT_TYPE_LABELS[type] || null;
}

/**
 * Cash collected for a paid EMI row. Prefers principal+interest components when set
 * so prepayment can leave the original schedule `amount` intact.
 */
function paidCashAmount(emi) {
  const principalPart = num(emi.principal_component);
  const interestPart = num(emi.interest_component);
  const penalPart = num(emi.penalty_component);
  if (principalPart > 0.009 || interestPart > 0.009) {
    return formatInr(principalPart + interestPart + penalPart);
  }
  return formatInr(num(emi.amount) + penalPart);
}

/**
 * Contract expected repayment. Ignores residual totals rewritten by old prepay approval
 * (e.g. ₹100) when they fall below principal.
 */
function resolveExpectedRepayment(app, principal, totalScheduled) {
  const storedTotal = num(app.total_repayment_amount);
  const scheduleTotal = formatInr(totalScheduled);
  if (storedTotal >= principal && storedTotal > 0.009) return storedTotal;
  if (scheduleTotal >= principal && scheduleTotal > 0.009) return scheduleTotal;
  const interestStored = num(app.interest_amount);
  if (interestStored > 0.009) return formatInr(principal + interestStored);
  return formatInr(Math.max(principal, storedTotal, scheduleTotal));
}

function paidInterestPortion(emi) {
  const explicit = num(emi.interest_component);
  if (explicit > 0) return explicit;
  const principalPart = num(emi.principal_component);
  const amount = num(emi.amount);
  if (principalPart > 0) return Math.max(0, amount - principalPart);
  return 0;
}

/**
 * Read-only composer for admin Loan Account view (Disbursement / Interest / SOA).
 * Does not mutate loan, fees, or ledger.
 * @param {number} applicationId
 * @param {{ emis?: Array } } [options] - pass preloaded EMIs to avoid a second repayments query
 */
async function composeLoanAccountView(applicationId, options = {}) {
  const appId = Number(applicationId);
  if (!Number.isFinite(appId) || appId <= 0) {
    throw new Error('Invalid application id');
  }

  const { getLoanTerms, sqlString } = require('../../../../config/loanTermsDefaults');
  const _terms = getLoanTerms();
  const baseSelect = `
       la.id, la.user_id, la.product_id, la.lead_id, la.loan_account_number,
       la.application_status,
       la.principal_amount, la.approved_amount, la.disbursement_amount, la.total_deductions,
       la.total_repayment_amount, la.interest_amount, la.tenure_days,
       la.applied_interest_rate_daily, la.interest_rate_per_day, la.approved_interest_rate,
       la.fee_breakdown, la.due_date, la.disbursed_at, la.submitted_at, la.created_at,
       la.closed_at,
       ${sqlString(_terms.scheme_code)} AS product_code,
       ${sqlString(_terms.scheme_name)} AS product_name,
       NULL AS ui_config,
       dbd.bank_name, dbd.branch_name, dbd.account_holder_name,
       dbd.account_number, dbd.account_number_masked, dbd.ifsc_code
  `;

  const app = await db.query(
    `SELECT ${baseSelect}
     FROM ${TABLES.LOAN_APPLICATIONS} la
     LEFT JOIN ${TABLES.DISBURSAL_BANK_DETAILS} dbd
       ON dbd.user_id = la.user_id AND dbd.is_primary = 1
     WHERE la.id = ?
     LIMIT 1`,
    [appId]
  );

  if (!app) {
    throw new Error('Application not found');
  }

  const config = resolveLoanAccountViewConfig(app);

  const emis = Array.isArray(options.emis)
    ? options.emis
    : await db.selectAll(
        TABLES.REPAYMENTS,
        'id, emi_number, amount, principal_component, interest_component, penalty_component, due_date, status, paid_at, payment_mode, utr_number, created_at',
        'loan_application_id = ?',
        [appId],
        'ORDER BY emi_number ASC'
      );

  let partPayments = Array.isArray(options.partPayments) ? options.partPayments : null;
  if (!partPayments) {
    try {
      partPayments = await db.queryAll(
        `SELECT id, amount, payment_date, allocated_amount, payment_mode, remarks
         FROM tbl_part_payments
         WHERE loan_application_id = ? AND status IN ('recorded', 'allocated')
         ORDER BY payment_date ASC, id ASC`,
        [appId]
      );
    } catch (err) {
      partPayments = [];
    }
  }

  const paidEmis = (emis || []).filter((e) => e.status === 'paid');
  const hasPartPaymentRows = (partPayments || []).some((p) => num(p.amount) > 0.001);
  const partReceipt = (partPayments || []).reduce((sum, p) => sum + num(p.amount), 0);
  const emiReceipt = paidEmis.reduce((sum, e) => {
    if (hasPartPaymentRows && String(e.payment_mode || '').toLowerCase() === 'part_payment') return sum;
    return sum + paidCashAmount(e);
  }, 0);
  const paidSettlement = await loadPaidSettlement(appId);
  const closedPenaltyWaiver = await loadClosedPenaltyWaiver(appId);
  // Waiver-tagged part rows are already inside amount_received — don't count them twice.
  const waiverTaggedPartReceipt = (partPayments || [])
    .filter(isWaiverTaggedPartPayment)
    .reduce((sum, p) => sum + num(p.amount), 0);
  const receiptTotal = paidSettlement
    ? formatInr(partReceipt + paidSettlement.amount)
    : closedPenaltyWaiver
      ? formatInr(partReceipt - waiverTaggedPartReceipt + closedPenaltyWaiver.amount)
      : formatInr(partReceipt + emiReceipt);
  const paidAmount = paidEmis.reduce((sum, e) => sum + paidCashAmount(e), 0);
  const totalScheduled = (emis || []).reduce((sum, e) => sum + num(e.amount), 0);
  const totalPenalty = (emis || []).reduce((sum, e) => sum + num(e.penalty_component), 0);

  const principal = num(app.approved_amount || app.principal_amount);
  const netDisbursed = num(app.disbursement_amount) || Math.max(0, principal - num(app.total_deductions));
  const deductions = num(app.total_deductions) || Math.max(0, principal - netDisbursed);
  const expectedRepayment = resolveExpectedRepayment(app, principal, totalScheduled);
  const storedInterest = num(app.interest_amount);
  const storedTotal = num(app.total_repayment_amount);
  const contractualInterest =
    storedInterest > 0.009 && storedTotal >= principal
      ? storedInterest
      : Math.max(0, formatInr(expectedRepayment - principal));
  const dailyRate = resolveDailyRatePercent(app);

  const disbursedAt = app.disbursed_at ? moment(app.disbursed_at) : null;
  const dueAt = app.due_date ? moment(app.due_date) : null;
  const lastPaidAt =
    paidEmis.length > 0 ? paidEmis[paidEmis.length - 1].paid_at || null : null;

  let tenureDays = num(app.tenure_days) || 0;
  if (disbursedAt && disbursedAt.isValid() && !tenureDays && dueAt && dueAt.isValid()) {
    tenureDays = Math.max(1, dueAt.diff(disbursedAt.clone().startOf('day'), 'days'));
  }

  const settlement = computeEarlySettlementTillToday({
    principal,
    dailyRatePercent: dailyRate,
    disbursedAt: app.disbursed_at,
    paidAmount,
    totalPenalty,
    applicationStatus: app.application_status,
    lastPaidAt,
  });

  const actualDaysUsed = settlement.actualDaysUsed;
  const normalInterestTillDate = settlement.normalInterestTillDate;
  const asOf = settlement.asOf ? moment(settlement.asOf) : moment().startOf('day');
  const balance = computeBalanceAfterPartPayments({
    repayments: emis,
    partPayments,
    asOfDate: asOf,
  });
  const payableToday = computePayableAsOfToday({
    earlySettlementAmount: settlement.earlySettlementAmount,
    repayments: emis,
    partPayments,
    asOfDate: asOf,
  });

  // A closed loan owes nothing: early closure leaves unaccrued contract interest in total_repayment_amount
  const statusClosed = ['closed', 'closed_without_full_penalty', 'settlement_closed'].includes(
    String(app.application_status || '').toLowerCase()
  );
  const showFlatFine =
    !statusClosed && !paidSettlement && !closedPenaltyWaiver && payableToday.basis === 'due_with_penalty';  const penaltyInterest = paidSettlement || closedPenaltyWaiver
    ? 0
    : showFlatFine
      ? payableToday.lateCharge
      : formatInr(totalPenalty);
  const totalInterestTillDate = formatInr(normalInterestTillDate + penaltyInterest);
  const contractOutstanding = Math.max(0, formatInr(expectedRepayment + totalPenalty - receiptTotal));
  const outstanding = statusClosed
    ? 0
    : showFlatFine
      ? payableToday.amount
      : contractOutstanding;
  const earlySettlementAmount = paidSettlement || closedPenaltyWaiver
    ? 0
    : payableToday.basis === 'early_settlement'
      ? payableToday.amount
      : settlement.earlySettlementAmount;
  if ((paidSettlement || closedPenaltyWaiver) && payableToday) {
    payableToday.amount = 0;
    payableToday.lateCharge = 0;
  }

  const isClosed =
    statusClosed ||
    (outstanding < 0.01 &&
      paidAmount > 0 &&
      app.application_status === 'disbursed');

  // Safer principal outstanding: never treat full EMI amount as principal when components missing
  let remainingPrincipal = principal;
  let paidInterestTotal = 0;
  for (const emi of paidEmis) {
    const pPart = paidPrincipalPortion(emi, remainingPrincipal);
    remainingPrincipal = Math.max(0, formatInr(remainingPrincipal - pPart));
    paidInterestTotal = formatInr(paidInterestTotal + paidInterestPortion(emi));
  }
  const principalOutstanding = statusClosed ? 0 : formatInr(remainingPrincipal);
  const interestOutstanding = statusClosed
    ? 0
    : formatInr(Math.max(0, contractualInterest - paidInterestTotal));

  const feeData = parseFeeBreakdown(app.fee_breakdown);
  const bounceCharge = formatInr(
    feeData.bounce_charge ||
      feeData.bounceCharge ||
      feeData._calculated?.bounce_charge ||
      0
  );

  const paymentTypes = paidEmis.length > 0 ? await loadPaymentTypesByRepayment(appId) : new Map();

  const statement = buildStatement({
    app,
    principal,
    netDisbursed: formatInr(netDisbursed),
    deductions: formatInr(deductions),
    contractualInterest,
    dailyRate,
    tenureDays,
    actualDaysUsed,
    isClosed,
    paidEmis,
    paymentTypes,
    partPayments,
    hasPartPaymentRows,
    outstanding,
    paidSettlement,
    closedPenaltyWaiver,
  });

  const loanRef = publicLoanRef(app);
  return {
    config,
    applicationId: app.id,
    leadId: app.lead_id || null,
    loanAccountNumber: app.loan_account_number || null,
    payableAsOfToday: payableToday,
    applicationNumber: loanRef,
    applicationStatus: app.application_status,
    product: {
      id: app.product_id,
      code: app.product_code,
      name: app.product_name,
    },
    summary: {
      loanAmount: formatInr(principal),
      totalPaid: receiptTotal,
      outstanding: formatInr(outstanding),
      loanCompleted: outstanding < 0.01 && receiptTotal > 0,
      principalLabel: 'Principal Disbursed',
      paidLabel: 'Collections Received',
      outstandingLabel: outstanding < 0.01
        ? 'Loan Completed'
        : showFlatFine
          ? 'Payable today'
          : 'Balance due on repayment date',
    },
    disbursement: {
      loanNo: loanRef,
      approvalAmount: formatInr(principal),
      netDisbursed: formatInr(netDisbursed),
      deduction: formatInr(deductions),
      bank: app.bank_name || null,
      accountNo: app.account_number || app.account_number_masked || null,
      ifsc: app.ifsc_code || null,
      disbursalStatus: app.disbursed_at
        ? 'Disbursed'
        : app.application_status === 'disbursed'
          ? 'Disbursed'
          : String(app.application_status || '—'),
      disbursedDate: formatDateDisplay(app.disbursed_at),
      repaymentDate: formatDateDisplay(app.due_date),
      dailyRoi: dailyRate,
      tenureDays,
      actualDaysUsed,
      penaltyDays: Math.max(0, actualDaysUsed - tenureDays),
      expectedInterestNoDelay: formatInr(contractualInterest),
      expectedRepayment: formatInr(expectedRepayment),
    },
    interest: {
      normalInterest: formatInr(normalInterestTillDate),
      penaltyInterest,
      totalInterest: totalInterestTillDate,
      interestCalculatedTill: formatDateDisplay(asOf),
      totalPaid: receiptTotal,
      finalOutstanding: formatInr(outstanding),
      earlySettlementAmount,
      earlySettlementRaw: settlement.earlySettlementAmount,
      flatFine: showFlatFine
        ? {
            contractDue: balance.contractDue,
            partPaid: balance.partPaid,
            partPaidOn: balance.partPaidOn,
            unpaidBeforeFine: balance.unpaidBeforeFine,
            lateCharge: payableToday.lateCharge,
            payable: payableToday.amount,
            steps: Math.abs(balance.lateCharge - payableToday.lateCharge) < 0.05 ? balance.steps : [],
            fineNote: balance.fineNote,
          }
        : null,
      loanStatus: String(app.application_status || '').toLowerCase() === 'settlement_closed'
        ? 'Settlement closed'
        : String(app.application_status || '').toLowerCase() === 'closed_without_full_penalty'
          ? 'Closed without full penalty'
          : isClosed
            ? 'Closed'
            : String(app.application_status || 'Active'),
      totalDiscount: paidSettlement
        ? paidSettlement.waiver
        : closedPenaltyWaiver
          ? closedPenaltyWaiver.waiver
          : 0,
    },
    statement: {
      loanAccountNumber: app.loan_account_number || app.lead_id || null,
      disbursedOnLabel: formatDateLong(app.disbursed_at),
      principalOutstanding,
      interestOutstanding,
      bounceCharge,
      penalInterest: penaltyInterest,
      totalPayable: formatInr(outstanding),
      totalPayableLabel: showFlatFine ? 'Payable today' : 'Total payable (on repayment date)',
      accruedInterestTillDate: formatInr(normalInterestTillDate),
      transactions: statement.transactions,
    },
  };
}

/**
 * Plain-language SOA ledger for ops (no I/P/Penal codes, no empty info rows).
 * Disbursement cash out = netDisbursed; fees shown separately so it matches Loan & Bank Details.
 */
function isWaiverTaggedPartPayment(payment) {
  return /penalty\s*waiver/i.test(String(payment?.remarks || ''));
}

function buildStatement({
  app,
  principal,
  netDisbursed,
  deductions,
  contractualInterest,
  dailyRate,
  tenureDays,
  actualDaysUsed = 0,
  isClosed = false,
  paidEmis,
  paymentTypes = new Map(),
  partPayments = [],
  hasPartPaymentRows = false,
  outstanding,
  paidSettlement = null,
  closedPenaltyWaiver = null,
}) {
  const transactions = [];
  let balance = 0;

  if (app.disbursed_at) {
    const paidToCustomer = formatInr(netDisbursed > 0 ? netDisbursed : principal);
    const feesDeducted = formatInr(
      deductions > 0 ? deductions : Math.max(0, principal - paidToCustomer)
    );

    balance = formatInr(balance + paidToCustomer);
    transactions.push({
      date: formatDateLong(app.disbursed_at),
      dateRaw: app.disbursed_at,
      description: 'Amount paid to customer (net disbursed)',
      type: 'debit',
      debit: paidToCustomer,
      credit: null,
      balance,
    });

    if (feesDeducted > 0.009) {
      balance = formatInr(balance + feesDeducted);
      transactions.push({
        date: formatDateLong(app.disbursed_at),
        dateRaw: app.disbursed_at,
        description: 'Fees deducted from loan',
        type: 'debit',
        debit: feesDeducted,
        credit: null,
        balance,
      });
    }

    // Keep book principal aligned if net + fees drifted from approval amount
    const bookedSoFar = formatInr(paidToCustomer + (feesDeducted > 0.009 ? feesDeducted : 0));
    const principalGap = formatInr(principal - bookedSoFar);
    if (principalGap > 0.009) {
      balance = formatInr(balance + principalGap);
      transactions.push({
        date: formatDateLong(app.disbursed_at),
        dateRaw: app.disbursed_at,
        description: 'Loan principal adjustment',
        type: 'debit',
        debit: principalGap,
        credit: null,
        balance,
      });
    }

    const interestDebit = formatInr(contractualInterest);
    if (interestDebit > 0) {
      balance = formatInr(balance + interestDebit);
      const rateLabel = dailyRate > 0 ? ` @ ${dailyRate}%/day` : '';
      const closedEarly = isClosed && actualDaysUsed > 0 && tenureDays > 0 && actualDaysUsed < tenureDays;
      const description = closedEarly
        ? `Interest charged (${actualDaysUsed} days${rateLabel})`
        : `Interest for full tenure (${tenureDays > 0 ? `${tenureDays} days` : 'full tenure'}${rateLabel})`;
      transactions.push({
        date: formatDateLong(app.disbursed_at),
        dateRaw: app.disbursed_at,
        description,
        type: 'debit',
        debit: interestDebit,
        credit: null,
        balance,
      });
    }
  }

  for (const emi of paidEmis) {
    // Settlement / Closed Without Full Penalty cash is shown on dedicated lines.
    if (paidSettlement || closedPenaltyWaiver) continue;
    if (hasPartPaymentRows && String(emi.payment_mode || '').toLowerCase() === 'part_payment') {
      continue;
    }
    const credit = paidCashAmount(emi);
    if (credit <= 0.009) continue;

    const penalPart = num(emi.penalty_component);
    const typeLabel = paymentTypeLabel(resolvePaymentType(emi, paymentTypes));
    let description = typeLabel ? `${typeLabel} received` : 'Customer payment received';
    if (penalPart > 0) {
      description += ` — includes late fee ₹${formatInr(penalPart).toLocaleString('en-IN')}`;
    }

    transactions.push({
      date: formatDateLong(emi.paid_at || emi.due_date),
      dateRaw: emi.paid_at || emi.due_date,
      description,
      type: 'credit',
      debit: null,
      credit,
      balance: 0,
      badge: typeLabel || 'Payment',
    });
  }

  for (const payment of partPayments || []) {
    // Cash already counted inside closedPenaltyWaiver.amount — avoid a second SOA credit.
    if (closedPenaltyWaiver && isWaiverTaggedPartPayment(payment)) continue;
    const credit = formatInr(num(payment.amount));
    if (credit <= 0.009) continue;
    transactions.push({
      date: formatDateLong(payment.payment_date),
      dateRaw: payment.payment_date,
      description: 'Part payment received',
      type: 'credit',
      debit: null,
      credit,
      balance: 0,
      badge: 'Part payment',
    });
  }

  if (paidSettlement && paidSettlement.amount > 0.009) {
    transactions.push({
      date: formatDateLong(paidSettlement.paidAt),
      dateRaw: paidSettlement.paidAt,
      description: 'Settlement received',
      type: 'credit',
      debit: null,
      credit: paidSettlement.amount,
      balance: 0,
      badge: 'Settlement',
    });
  }

  // Late charge often never hit the SOA book while EMI stayed open after part payments.
  // Book it before the waiver cash/waiver credits so they clear cleanly instead of showing as excess.
  if (closedPenaltyWaiver && closedPenaltyWaiver.penaltyAmount > 0.009) {
    transactions.push({
      date: formatDateLong(closedPenaltyWaiver.paidAt),
      dateRaw: closedPenaltyWaiver.paidAt,
      description: 'Late charge accrued',
      type: 'debit',
      debit: closedPenaltyWaiver.penaltyAmount,
      credit: null,
      balance: 0,
      badge: 'Late charge',
    });
  }

  if (closedPenaltyWaiver && closedPenaltyWaiver.amount > 0.009) {
    transactions.push({
      date: formatDateLong(closedPenaltyWaiver.paidAt),
      dateRaw: closedPenaltyWaiver.paidAt,
      description: 'Closed Without Full Penalty received',
      type: 'credit',
      debit: null,
      credit: closedPenaltyWaiver.amount,
      balance: 0,
      badge: 'Closed Without Full Penalty',
    });
  }

  transactions.sort((a, b) => {
    const aTime = moment(a.dateRaw).valueOf() || 0;
    const bTime = moment(b.dateRaw).valueOf() || 0;
    if (aTime !== bTime) return aTime - bTime;
    if (a.type === b.type) return 0;
    return a.type === 'debit' ? -1 : 1;
  });

  if (paidSettlement && paidSettlement.waiver > 0.009) {
    transactions.push({
      date: formatDateLong(paidSettlement.paidAt),
      dateRaw: paidSettlement.paidAt,
      description: 'Amount waived on settlement',
      type: 'credit',
      debit: null,
      credit: paidSettlement.waiver,
      balance: 0,
      badge: 'Waiver',
    });
  }

  if (closedPenaltyWaiver && closedPenaltyWaiver.waiver > 0.009) {
    transactions.push({
      date: formatDateLong(closedPenaltyWaiver.paidAt),
      dateRaw: closedPenaltyWaiver.paidAt,
      description: 'Late charge waived (Closed Without Full Penalty)',
      type: 'credit',
      debit: null,
      credit: closedPenaltyWaiver.waiver,
      balance: 0,
      badge: 'Waiver',
    });
  }

  let running = 0;
  for (const tx of transactions) {
    if (tx.type === 'debit') {
      running = formatInr(running + num(tx.debit));
      tx.balance = running;
      continue;
    }

    const credit = num(tx.credit);
    // Part/prepay cash after book is already cleared: show as excess, keep balance at 0
    if (running < 0.01 && credit > 0.009) {
      const desc = String(tx.description || '').toLowerCase();
      const keepLabel =
        desc.includes('waiv') ||
        desc.includes('closed without') ||
        desc.includes('settlement received');
      if (!keepLabel) {
        tx.description = 'Excess payment (above book balance)';
        tx.badge = 'Excess';
      }
      tx.balance = 0;
      continue;
    }

    running = formatInr(Math.max(0, running - credit));
    tx.balance = running;
  }

  if (transactions.length && outstanding < 0.01) {
    transactions[transactions.length - 1].balance = 0;
  }

  return { transactions };
}

async function loadPaidSettlement(applicationId) {
  try {
    const row = await db.query(
      `SELECT proposed_settlement_amount, original_due_amount, action_taken_at
       FROM tbl_settlement_requests
       WHERE loan_application_id = ? AND status IN ('settlement_paid', 'completed')
       ORDER BY id DESC
       LIMIT 1`,
      [applicationId]
    );
    const amount = formatInr(row?.proposed_settlement_amount);
    if (!row || amount <= 0) return null;
    const originalDue = formatInr(row.original_due_amount);
    return {
      amount,
      waiver: formatInr(Math.max(0, originalDue - amount)),
      paidAt: row.action_taken_at || null,
    };
  } catch (err) {
    console.warn('[LoanAccountView] Paid settlement lookup failed:', err.message);
    return null;
  }
}

async function loadClosedPenaltyWaiver(applicationId) {
  try {
    const row = await db.query(
      `SELECT amount_received, waiver_amount, penalty_amount, closed_at, agreed_settlement_amount
       FROM ${TABLES.PENALTY_WAIVERS}
       WHERE loan_application_id = ? AND status = 'closed'
       ORDER BY id DESC
       LIMIT 1`,
      [applicationId]
    );
    if (!row) return null;
    const amount = formatInr(row.amount_received || row.agreed_settlement_amount);
    const waiver = formatInr(row.waiver_amount);
    if (amount <= 0.009 && waiver <= 0.009) return null;
    return {
      amount,
      waiver,
      penaltyAmount: formatInr(row.penalty_amount),
      paidAt: row.closed_at || null,
    };
  } catch (err) {
    console.warn('[LoanAccountView] Closed penalty waiver lookup failed:', err.message);
    return null;
  }
}

module.exports = {
  composeLoanAccountView,
  loadPaymentTypesByRepayment,
  resolvePaymentType,
  paymentTypeLabel,
  paidCashAmount,
  resolveExpectedRepayment,
  computeEarlySettlementTillToday,
  resolveDailyRatePercent,
};
