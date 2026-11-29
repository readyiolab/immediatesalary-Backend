const moment = require('moment');
const { PENAL_INTEREST_RATE } = require('../../../../config/constants');

const num = (v, fallback = 0) => {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : fallback;
};

const round2 = (v) => Math.round(num(v) * 100) / 100;

/**
 * Daily interest rate as percent (e.g. 1 = 1%/day).
 * Only applied_interest_rate_daily is trusted — other columns use different units.
 */
function resolveDailyRatePercent(appOrRate) {
  if (appOrRate == null) return 0;
  if (typeof appOrRate === 'number' || typeof appOrRate === 'string') {
    const applied = num(appOrRate);
    return applied > 0 ? applied : 0;
  }
  const applied = num(appOrRate.applied_interest_rate_daily);
  return applied > 0 ? applied : 0;
}

/**
 * Early settlement (till as-of date) — same math as Loan Account view.
 *
 * earlySettlement = max(0, round2(principal + interestTillDate + totalPenalty - paidAmount))
 */
function computeEarlySettlementTillToday({
  principal,
  dailyRatePercent,
  disbursedAt,
  paidAmount = 0,
  totalPenalty = 0,
  asOfDate = null,
  applicationStatus = null,
  lastPaidAt = null,
} = {}) {
  const principalAmt = num(principal);
  const dailyRate = resolveDailyRatePercent(dailyRatePercent);
  const paid = num(paidAmount);
  const penalty = num(totalPenalty);

  const today = moment().startOf('day');
  let asOf = asOfDate ? moment(asOfDate).startOf('day') : today;
  if (['closed', 'settlement_closed'].includes(String(applicationStatus || '').toLowerCase()) && lastPaidAt) {
    const paidMoment = moment(lastPaidAt);
    if (paidMoment.isValid()) asOf = paidMoment.startOf('day');
  }

  let actualDaysUsed = 0;
  const disbursed = disbursedAt ? moment(disbursedAt) : null;
  if (disbursed && disbursed.isValid()) {
    actualDaysUsed = Math.max(1, asOf.diff(disbursed.clone().startOf('day'), 'days') || 1);
  }

  const normalInterestTillDate =
    Math.round(principalAmt * (dailyRate / 100) * actualDaysUsed * 1000) / 1000;

  const earlySettlementAmount = Math.max(
    0,
    round2(principalAmt + normalInterestTillDate + penalty - paid)
  );

  return {
    earlySettlementAmount,
    normalInterestTillDate,
    actualDaysUsed,
    dailyRatePercent: dailyRate,
    principal: principalAmt,
    paidAmount: paid,
    totalPenalty: penalty,
    asOf: asOf.toDate(),
  };
}

const UNPAID_REPAYMENT_STATUSES = new Set(['pending', 'under_review']);

function startOfDay(value) {
  if (!value) return null;
  const m = moment(value);
  return m.isValid() ? m.clone().startOf('day') : null;
}

/**
 * Flat-loan balance after part payments.
 *
 * Contract interest does not change. A part payment reduces what is still unpaid.
 * After the due date the late fee is 2% per day of that unpaid balance.
 * The balance used for the fee drops on the day after the part payment;
 * earlier overdue days stay on the higher balance.
 * A stored penalty is not applied here.
 */
function computeBalanceAfterPartPayments({
  repayments = [],
  partPayments = [],
  asOfDate = null,
  penalRate = PENAL_INTEREST_RATE,
} = {}) {
  const asOf = asOfDate ? moment(asOfDate).startOf('day') : moment().startOf('day');
  const rate = num(penalRate, PENAL_INTEREST_RATE);

  const open = (repayments || [])
    .filter((rep) => UNPAID_REPAYMENT_STATUSES.has(String(rep.status || 'pending').toLowerCase()))
    .map((rep) => ({
      id: rep.id,
      amount: num(rep.amount != null ? rep.amount : rep.principal),
      due: startOfDay(rep.due_date),
      storedPenalty: num(rep.penalty_component),
    }))
    .filter((rep) => rep.due)
    .sort((a, b) => a.due.valueOf() - b.due.valueOf() || num(a.id) - num(b.id));

  const contractDue = round2(open.reduce((sum, rep) => sum + rep.amount, 0));
  const dueCount = open.filter((rep) => !rep.due.isAfter(asOf)).length;

  const credits = (partPayments || [])
    .map((payment) => {
      const amount = Math.max(0, round2(num(payment.amount) - num(payment.allocated_amount)));
      const date = startOfDay(payment.payment_date || payment.paymentDate) || asOf.clone();
      return { amount, date };
    })
    .filter((payment) => payment.amount > 0.001 && !payment.date.isAfter(asOf))
    .sort((a, b) => a.date.valueOf() - b.date.valueOf());

  const partPaid = round2(credits.reduce((sum, credit) => sum + credit.amount, 0));
  const remaining = open.map((rep) => rep.amount);
  const reductions = open.map(() => []);

  for (const credit of credits) {
    let left = credit.amount;
    const effectiveFrom = credit.date.clone().add(1, 'day');
    for (let i = 0; i < open.length && left > 0.001; i += 1) {
      if (remaining[i] <= 0.001) continue;
      const take = round2(Math.min(remaining[i], left));
      remaining[i] = round2(remaining[i] - take);
      left = round2(left - take);
      reductions[i].push({ effectiveFrom, amount: take });
    }
  }

  const unpaidBeforeFine = round2(Math.max(0, contractDue - partPaid));
  const daily = [];
  if (open.length) {
    const cursor = open[0].due.clone().add(1, 'day');
    while (!cursor.isAfter(asOf)) {
      let balance = 0;
      for (let i = 0; i < open.length; i += 1) {
        if (!open[i].due.isBefore(cursor)) continue;
        let reduced = 0;
        for (const reduction of reductions[i]) {
          if (!reduction.effectiveFrom.isAfter(cursor)) reduced += reduction.amount;
        }
        balance += Math.max(0, open[i].amount - reduced);
      }
      balance = round2(balance);
      const charge = round2(balance * rate);
      daily.push({ day: cursor.format('YYYY-MM-DD'), balance, charge });
      cursor.add(1, 'day');
    }
  }

  const steps = [];
  let lateCharge = 0;
  for (const row of daily) {
    lateCharge = round2(lateCharge + row.charge);
    const last = steps[steps.length - 1];
    if (last && last.balance === row.balance) {
      last.days += 1;
      last.charge = round2(last.charge + row.charge);
      last.to = row.day;
    } else {
      steps.push({
        days: 1,
        balance: row.balance,
        charge: row.charge,
        from: row.day,
        to: row.day,
      });
    }
  }

  const emis = open.map((rep, index) => {
    let emiLate = 0;
    const emiSteps = [];
    const cursor = rep.due.clone().add(1, 'day');
    while (!cursor.isAfter(asOf)) {
      let reduced = 0;
      for (const reduction of reductions[index]) {
        if (!reduction.effectiveFrom.isAfter(cursor)) reduced += reduction.amount;
      }
      const balance = round2(Math.max(0, rep.amount - reduced));
      const charge = round2(balance * rate);
      emiLate = round2(emiLate + charge);
      const last = emiSteps[emiSteps.length - 1];
      if (last && last.balance === balance) {
        last.days += 1;
        last.charge = round2(last.charge + charge);
      } else {
        emiSteps.push({ days: 1, balance, charge });
      }
      cursor.add(1, 'day');
    }
    const unpaid = round2(Math.max(0, remaining[index]));
    return {
      id: rep.id,
      contractDue: round2(rep.amount),
      unpaidBeforeFine: unpaid,
      lateCharge: emiLate,
      payable: round2(unpaid + emiLate),
      steps: emiSteps,
      dueDate: rep.due.format('YYYY-MM-DD'),
    };
  });

  return {
    contractDue,
    partPaid,
    partPaidOn: credits[0] ? credits[0].date.format('YYYY-MM-DD') : null,
    partPaidDates: credits.map((credit) => credit.date.format('YYYY-MM-DD')),
    unpaidBeforeFine,
    lateCharge,
    payable: round2(unpaidBeforeFine + lateCharge),
    steps,
    emis,
    dueCount,
    penalRate: rate,
    fineNote: '2% per day on the unpaid balance',
  };
}

/**
 * Amount the customer must pay today.
 *
 * Before any unpaid EMI is due: early settlement (interest only for days used),
 * minus part payments already received.
 * Once an unpaid EMI is due or overdue: unpaid contract after part payments,
 * plus the flat-loan late fee on that unpaid balance.
 * With no part payment, a higher stored penalty still wins over the live fine.
 */
function computePayableAsOfToday({
  earlySettlementAmount = 0,
  repayments = [],
  partPayments = [],
  asOfDate = null,
} = {}) {
  const asOf = asOfDate ? moment(asOfDate).startOf('day') : moment().startOf('day');
  const balance = computeBalanceAfterPartPayments({
    repayments,
    partPayments,
    asOfDate: asOf,
  });

  if (balance.dueCount === 0) {
    return {
      amount: round2(Math.max(0, num(earlySettlementAmount) - balance.partPaid)),
      lateCharge: 0,
      emiDue: 0,
      basis: 'early_settlement',
      balance,
    };
  }

  if (balance.partPaid > 0.001) {
    return {
      amount: balance.payable,
      lateCharge: balance.lateCharge,
      emiDue: balance.unpaidBeforeFine,
      basis: 'due_with_penalty',
      balance,
    };
  }

  let emiDue = 0;
  let lateCharge = 0;
  for (const rep of repayments || []) {
    if (!UNPAID_REPAYMENT_STATUSES.has(String(rep.status || '').toLowerCase())) continue;
    if (!rep.due_date) continue;
    const due = moment(rep.due_date).startOf('day');
    if (!due.isValid() || due.isAfter(asOf)) continue;

    const amount = num(rep.amount);
    const daysOverdue = asOf.diff(due, 'days');
    const livePenalty =
      daysOverdue > 0
        ? Math.round(amount * PENAL_INTEREST_RATE * daysOverdue * 1000) / 1000
        : 0;
    emiDue += amount;
    lateCharge += Math.max(num(rep.penalty_component), livePenalty);
  }

  return {
    amount: round2(emiDue + lateCharge),
    lateCharge: round2(lateCharge),
    emiDue: round2(emiDue),
    basis: 'due_with_penalty',
    balance,
  };
}

module.exports = {
  num,
  round2,
  resolveDailyRatePercent,
  computeEarlySettlementTillToday,
  computeBalanceAfterPartPayments,
  computePayableAsOfToday,
};
