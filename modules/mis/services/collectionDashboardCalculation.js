/**
 * Collection Efficiency dashboard formulas.
 *
 * Pure: no database and no clock. Receipts are allocated FIFO to a loan's
 * installments in due-date order, then every KPI, chart, queue, and row
 * reads that allocation. A zero denominator is null, which the UI shows as N/A.
 */
const { daysBetween } = require('./loanBookCalculation');

const PAID_EPS = 0.009;
const MAX_COMPARE_DAYS = 366;
const DPD_BUCKETS = Object.freeze([
  { id: '1-30', label: '1–30', min: 1, max: 30 },
  { id: '31-60', label: '31–60', min: 31, max: 60 },
  { id: '61-90', label: '61–90', min: 61, max: 90 },
  { id: '90+', label: '90+', min: 91, max: Infinity },
]);
const TENURE_BANDS = Object.freeze([
  { id: 'up-to-30', min: 0, max: 30 },
  { id: '31-60', min: 31, max: 60 },
  { id: '61-90', min: 61, max: 90 },
  { id: '91-plus', min: 91, max: Infinity },
]);
const CLOSED = new Set(['closed', 'closed_without_full_penalty', 'settlement_closed', 'settled']);
const NO_TARGET = 'No rupee collection target is stored. Staff daily targets are case counts, not money.';
const NO_COST = 'Collection operating costs are not stored.';
const NO_DENOM = 'Denominator is zero';

const FORMULA = Object.freeze({
  scheduled: 'Sum of installment amounts whose due dates fall in the selected period.',
  collected: 'Sum of settled receipt allocations to those installments, minus reversals. Receipts are not shared across installments.',
  efficiency: 'Amount collected against scheduled installments ÷ total scheduled repayment × 100.',
  outstanding: 'Scheduled repayment minus net allocations, floored at zero on each installment.',
  emiRate: 'Installments fully paid ÷ installments due × 100. A partial payment is not fully paid.',
  partialRate: 'Installments with a payment greater than zero and less than the amount due ÷ installments due × 100.',
  onTimeRate: 'Installments fully paid on or before the due date ÷ installments due × 100. Paid late is not on time.',
  dueToday: 'Unpaid balance of installments whose due date is the as-on date.',
  dueMonth: 'Unpaid balance of installments whose due date falls in the as-on calendar month.',
  upcoming: 'Unpaid balance of installments due after the as-on date and within the selected horizon.',
  overdueAmount: 'Unpaid balance of installments past the due date. Grace period is 0 days.',
  overdueAccounts: 'Loans with at least one overdue installment ÷ active loans in the filtered set × 100.',
  overdueInstallments: 'Overdue installments ÷ installments due in the filtered set × 100.',
  avgDpd: 'Age of each overdue loan’s oldest unpaid installment ÷ number of those loans.',
  recovery: 'Net payments in the period allocated to balances already overdue at the period start ÷ that opening overdue balance × 100.',
  bounceRate: 'Distinct failed EMI attempts ÷ distinct eligible EMI attempts × 100. A failed attempt is not a collection.',
  failedAmount: 'Sum of amounts on eligible failed EMI attempts. This is exposure, not a loss, and is not added to collections.',
  successRate: 'Distinct settled EMI attempts ÷ distinct eligible EMI attempts × 100. Success means final settlement.',
  bounceRecovery: 'Net amount later allocated to installments that had a failed attempt ÷ the failed attempt amount × 100.',
  ptpRate: 'PTP commitments kept by the promise date ÷ commitments due for evaluation × 100. Pending future promises and cancelled promises are excluded.',
  ptpAmount: 'Amount collected against evaluated PTP commitments ÷ amount promised × 100. One payment is not counted on two promises.',
  ptpBroken: 'PTP commitments not kept by the promise date ÷ commitments due for evaluation × 100.',
  agentEfficiency: 'Collections on loans assigned to an agent ÷ scheduled amount on those loans × 100. One loan has one agent.',
  accountsContacted: 'Distinct assigned loans with a completed follow-up in the period ÷ distinct assigned loans in the filtered set × 100.',
  perAgent: 'Net collections on assigned loans ÷ number of agents who have an assigned loan in the filtered set.',
  avgDelay: 'Days from the due date to full settlement, counting on-time and early as zero, ÷ installments fully settled in the cohort.',
  reliability: 'Installments fully paid by the due date ÷ matured installments in the cohort × 100.',
  repeatDelinquency: 'Loans with more than one installment paid late or still overdue ÷ loans with at least two matured installments × 100.',
  expected: 'Unpaid balance in the horizon × the on-time rate of matured installments in the same filters. This is a historical assumption, not a prediction model.',
  accuracy: '1 − |forecast − actual| ÷ actual × 100, using the prior period on-time rate as the forecast. Blank when actual collections are zero.',
  wape: 'Sum of |forecast − actual| ÷ sum of actual × 100 across the selected period buckets.',
  followUps: 'Follow-ups completed by their due date ÷ follow-ups due in the period × 100. Cancelled follow-ups are excluded.',
  timeToCollect: 'Days from the due date to full settlement ÷ installments settled after the due date.',
  target: NO_TARGET,
  cost: NO_COST,
});

function num(value) {
  if (value === null || value === undefined || value === '') return 0;
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function round2(value) {
  return Math.round((num(value) + Number.EPSILON) * 100) / 100;
}

function round1(value) {
  return Math.round((num(value) + Number.EPSILON) * 10) / 10;
}

function isoDate(value) {
  if (!value) return null;
  const s = String(value).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

function addDays(iso, days) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

function monthEnd(iso) {
  const [y, m] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m, 0));
  return dt.toISOString().slice(0, 10);
}

function weekStart(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  const day = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const diff = day === 0 ? -6 : 1 - day;
  return addDays(iso, diff);
}

function inRange(date, from, to) {
  return !!date && date >= from && date <= to;
}

function rate(part, whole) {
  if (!(whole > 0)) return { value: null, naReason: NO_DENOM };
  return { value: round1((part / whole) * 100), naReason: null };
}

function loanTypeOf(row) {
  return num(row.loanCycle) > 1 ? 'Repeat' : 'Fresh';
}

function tenureBand(days) {
  const n = num(days);
  const band = TENURE_BANDS.find((b) => n >= b.min && n <= b.max);
  return band ? band.id : '91-plus';
}

function dpdBucket(dpd) {
  if (!(dpd > 0)) return null;
  const band = DPD_BUCKETS.find((b) => dpd >= b.min && dpd <= b.max);
  return band ? band.id : '90+';
}

function grainKey(date, grain) {
  if (grain === 'day') return date;
  if (grain === 'week') return weekStart(date);
  if (grain === 'quarter') {
    const month = Number(date.slice(5, 7));
    return `${date.slice(0, 4)}-Q${Math.floor((month - 1) / 3) + 1}`;
  }
  return date.slice(0, 7);
}

/**
 * Allocate each loan's receipts onto its installments, oldest due date first.
 * A negative receipt removes the newest allocations (a reversal).
 */
function allocate(installments, receipts) {
  const byLoan = new Map();
  for (const raw of installments || []) {
    const dueDate = isoDate(raw.dueDate);
    if (!dueDate || raw.loanId == null) continue;
    const row = {
      repaymentId: raw.repaymentId,
      loanId: raw.loanId,
      emiNumber: num(raw.emiNumber) || 1,
      dueDate,
      amount: round2(raw.amount),
      penalty: round2(raw.penalty),
      loanStatus: String(raw.loanStatus || ''),
      loanCycle: num(raw.loanCycle) || 1,
      tenureDays: num(raw.tenureDays),
      customerName: raw.customerName || '',
      customerCode: raw.customerCode || '',
      loanAccount: raw.loanAccount || '',
      state: raw.state || '',
      agentId: raw.agentId == null || raw.agentId === '' ? null : Number(raw.agentId),
      agentName: raw.agentName || '',
      allocated: 0,
      allocations: [],
      settlementDate: null,
    };
    if (!byLoan.has(row.loanId)) byLoan.set(row.loanId, []);
    byLoan.get(row.loanId).push(row);
  }
  for (const list of byLoan.values()) {
    list.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.emiNumber - b.emiNumber || num(a.repaymentId) - num(b.repaymentId));
  }

  const receiptsByLoan = new Map();
  for (const raw of receipts || []) {
    const paymentDate = isoDate(raw.paymentDate);
    if (!paymentDate || raw.loanId == null) continue;
    const amount = round2(raw.amount);
    if (!amount) continue;
    if (!receiptsByLoan.has(raw.loanId)) receiptsByLoan.set(raw.loanId, []);
    receiptsByLoan.get(raw.loanId).push({
      amount,
      paymentDate,
      paymentMode: raw.paymentMode || '',
      id: num(raw.id),
    });
  }

  for (const [loanId, list] of byLoan) {
    const lines = (receiptsByLoan.get(loanId) || []).slice()
      .sort((a, b) => a.paymentDate.localeCompare(b.paymentDate) || a.id - b.id);
    for (const line of lines) applyReceipt(list, line);
  }
  return [...byLoan.values()].flat();
}

function recomputeSettlement(inst) {
  let running = 0;
  inst.settlementDate = null;
  inst.allocated = 0;
  for (const line of inst.allocations) {
    inst.allocated = round2(inst.allocated + line.amount);
    running = inst.allocated;
    if (running >= inst.amount - PAID_EPS) {
      inst.settlementDate = line.paymentDate;
      break;
    }
  }
  inst.allocated = round2(inst.allocations.reduce((sum, line) => sum + line.amount, 0));
  if (inst.allocated < inst.amount - PAID_EPS) inst.settlementDate = null;
}

function applyReceipt(list, line) {
  let left = line.amount;
  if (left > 0) {
    for (const inst of list) {
      if (left <= PAID_EPS) break;
      const room = round2(inst.amount - inst.allocated);
      if (room <= PAID_EPS) continue;
      const take = round2(Math.min(room, left));
      inst.allocations.push({ amount: take, paymentDate: line.paymentDate, paymentMode: line.paymentMode });
      inst.allocated = round2(inst.allocated + take);
      if (!inst.settlementDate && inst.allocated >= inst.amount - PAID_EPS) inst.settlementDate = line.paymentDate;
      left = round2(left - take);
    }
    return;
  }
  let undo = round2(-left);
  for (let i = list.length - 1; i >= 0 && undo > PAID_EPS; i -= 1) {
    const inst = list[i];
    while (inst.allocations.length && undo > PAID_EPS) {
      const last = inst.allocations[inst.allocations.length - 1];
      const take = round2(Math.min(last.amount, undo));
      last.amount = round2(last.amount - take);
      undo = round2(undo - take);
      if (last.amount <= PAID_EPS) inst.allocations.pop();
    }
    recomputeSettlement(inst);
  }
}

function unpaidOf(inst) {
  return round2(Math.max(0, inst.amount - inst.allocated));
}

function isFullyPaid(inst) {
  return inst.amount > 0 && inst.allocated >= inst.amount - PAID_EPS;
}

function isPartial(inst) {
  return inst.allocated > PAID_EPS && !isFullyPaid(inst);
}

function enrich(inst, asOn) {
  const unpaid = unpaidOf(inst);
  const dpd = unpaid > PAID_EPS && inst.dueDate < asOn ? daysBetween(inst.dueDate, asOn) : 0;
  const fullyPaid = isFullyPaid(inst);
  const partial = isPartial(inst);
  let status = 'upcoming';
  if (fullyPaid) status = 'paid';
  else if (partial) status = 'partially_paid';
  else if (inst.dueDate === asOn) status = 'due_today';
  else if (inst.dueDate < asOn) status = 'overdue';
  const timing = !inst.settlementDate
    ? null
    : inst.settlementDate < inst.dueDate
      ? 'before'
      : inst.settlementDate > inst.dueDate
        ? 'after'
        : 'on';
  let tone = 'on_track';
  if (dpd >= 31 || (inst.loanStatus === 'defaulted' && unpaid > PAID_EPS)) tone = 'critical';
  else if (dpd >= 1) tone = 'overdue';
  else if (partial || (unpaid > PAID_EPS && inst.dueDate <= addDays(asOn, 7))) tone = 'at_risk';
  const modes = [...new Set(inst.allocations.map((line) => line.paymentMode).filter(Boolean))];
  return {
    ...inst,
    unpaid,
    dpd,
    fullyPaid,
    partial,
    status,
    timing,
    tone,
    loanType: loanTypeOf(inst),
    tenureBand: tenureBand(inst.tenureDays),
    dpdBucket: dpdBucket(dpd),
    paymentModes: modes,
    onTime: fullyPaid && !!inst.settlementDate && inst.settlementDate <= inst.dueDate,
    lateDays: fullyPaid && inst.settlementDate ? Math.max(0, daysBetween(inst.dueDate, inst.settlementDate)) : null,
    overdueAmount: dpd > 0 ? unpaid : 0,
    active: !CLOSED.has(inst.loanStatus),
  };
}

function matchesFilters(row, filters, from, to, asOn) {
  if (from && to && !inRange(row.dueDate, from, to)) return false;
  if (filters.status === 'defaulted') {
    if (row.loanStatus !== 'defaulted') return false;
  } else if (filters.status && row.status !== filters.status) return false;
  if (filters.loanType && row.loanType.toLowerCase() !== String(filters.loanType).toLowerCase()) return false;
  if (filters.tenureBand && row.tenureBand !== filters.tenureBand) return false;
  if (filters.state && row.state.toLowerCase() !== String(filters.state).toLowerCase()) return false;
  if (filters.agentId != null && filters.agentId !== '' && Number(row.agentId) !== Number(filters.agentId)) return false;
  if (filters.dpdBucket && row.dpdBucket !== filters.dpdBucket) return false;
  if (filters.outstandingMin != null && filters.outstandingMin !== '' && row.unpaid < num(filters.outstandingMin)) return false;
  if (filters.outstandingMax != null && filters.outstandingMax !== '' && row.unpaid > num(filters.outstandingMax)) return false;
  if (filters.overdueMin != null && filters.overdueMin !== '' && row.overdueAmount < num(filters.overdueMin)) return false;
  if (filters.overdueMax != null && filters.overdueMax !== '' && row.overdueAmount > num(filters.overdueMax)) return false;
  if (filters.paymentMode) {
    const mode = String(filters.paymentMode).toLowerCase();
    if (!row.paymentModes.some((item) => item.toLowerCase() === mode)) return false;
  }
  if (filters.timing && row.timing !== filters.timing) return false;
  if (filters.search) {
    const q = String(filters.search).trim().toLowerCase();
    const hay = `${row.customerName} ${row.customerCode} ${row.loanAccount}`.toLowerCase();
    if (!hay.includes(q)) return false;
  }
  if (filters.asOn && row.dueDate > asOn && filters.onlyMatured) return false;
  return true;
}

function scopeMatch(row, filters) {
  return matchesFilters(row, filters, '0001-01-01', '9999-12-31', '9999-12-31');
}

function openingOverdue(installments, receipts, periodFrom) {
  const prior = (receipts || []).filter((row) => isoDate(row.paymentDate) && isoDate(row.paymentDate) < periodFrom);
  const rows = allocate(installments, prior);
  const map = new Map();
  let balance = 0;
  for (const inst of rows) {
    const unpaid = unpaidOf(inst);
    if (inst.dueDate < periodFrom && unpaid > PAID_EPS) {
      map.set(inst.repaymentId, unpaid);
      balance += unpaid;
    }
  }
  return { map, balance: round2(balance) };
}

function recoveredInPeriod(fullRows, openingMap, from, to) {
  let recovered = 0;
  for (const inst of fullRows) {
    const cap = openingMap.get(inst.repaymentId);
    if (!cap) continue;
    let got = 0;
    for (const line of inst.allocations) {
      if (line.paymentDate >= from && line.paymentDate <= to) got += line.amount;
    }
    recovered += Math.min(cap, round2(got));
  }
  return round2(recovered);
}

function sum(rows, pick) {
  return round2(rows.reduce((acc, row) => acc + num(pick(row)), 0));
}

function distinct(rows, pick) {
  return new Set(rows.map(pick).filter((value) => value != null && value !== '')).size;
}

function ptpAmounts(commitments, allocations, asOn) {
  const byLoan = new Map();
  for (const line of allocations) {
    if (!byLoan.has(line.loanId)) byLoan.set(line.loanId, []);
    byLoan.get(line.loanId).push(line);
  }
  const result = new Map();
  const groups = new Map();
  for (const ptp of commitments) {
    if (!groups.has(ptp.loanId)) groups.set(ptp.loanId, []);
    groups.get(ptp.loanId).push(ptp);
  }
  for (const [loanId, list] of groups) {
    const pool = (byLoan.get(loanId) || []).slice().sort((a, b) => a.paymentDate.localeCompare(b.paymentDate));
    let index = 0;
    let left = pool[0] ? pool[0].amount : 0;
    const ordered = list.slice().sort((a, b) => String(a.promiseDate).localeCompare(String(b.promiseDate)) || a.id - b.id);
    for (const ptp of ordered) {
      const created = isoDate(ptp.createdDate) || '0001-01-01';
      let need = round2(ptp.promiseAmount);
      let got = 0;
      while (need > PAID_EPS && index < pool.length) {
        const line = pool[index];
        if (line.paymentDate < created || line.paymentDate > asOn) {
          if (line.paymentDate < created) {
            index += 1;
            left = pool[index] ? pool[index].amount : 0;
            continue;
          }
          break;
        }
        const take = round2(Math.min(need, left));
        got = round2(got + take);
        need = round2(need - take);
        left = round2(left - take);
        if (left <= PAID_EPS) {
          index += 1;
          left = pool[index] ? pool[index].amount : 0;
        }
      }
      result.set(ptp.id, got);
    }
  }
  return result;
}

function measureCohort(rows, extras) {
  const due = rows.filter((row) => row.amount > 0);
  const scheduled = sum(due, (row) => row.amount);
  const collected = sum(due, (row) => Math.min(row.allocated, row.amount));
  const outstanding = sum(due, (row) => row.unpaid);
  const fully = due.filter((row) => row.fullyPaid).length;
  const partial = due.filter((row) => row.partial).length;
  const onTime = due.filter((row) => row.onTime).length;
  const settled = due.filter((row) => row.fullyPaid && row.lateDays != null);
  const lateSettled = settled.filter((row) => row.lateDays > 0);
  const overdueRows = rows.filter((row) => row.dpd > 0);
  const overdueLoans = distinct(overdueRows, (row) => row.loanId);
  const activeLoans = distinct(rows.filter((row) => row.active), (row) => row.loanId);
  const oldest = new Map();
  for (const row of overdueRows) {
    const prev = oldest.get(row.loanId);
    if (prev == null || row.dpd > prev) oldest.set(row.loanId, row.dpd);
  }
  const dpdValues = [...oldest.values()];
  const matured = due.filter((row) => row.dueDate <= extras.asOn);
  const maturedOnTime = matured.filter((row) => row.onTime).length;
  const byLoan = new Map();
  for (const row of matured) {
    if (!byLoan.has(row.loanId)) byLoan.set(row.loanId, []);
    byLoan.get(row.loanId).push(row);
  }
  let repeatEligible = 0;
  let repeatHit = 0;
  for (const list of byLoan.values()) {
    if (list.length < 2) continue;
    repeatEligible += 1;
    const episodes = list.filter((row) => row.dpd > 0 || (row.lateDays != null && row.lateDays > 0)).length;
    if (episodes > 1) repeatHit += 1;
  }
  return {
    count: due.length,
    scheduled,
    collected,
    outstanding,
    fully,
    partial,
    onTime,
    settled,
    lateSettled,
    overdueRows,
    overdueLoans,
    activeLoans,
    avgDpd: dpdValues.length ? round1(dpdValues.reduce((a, b) => a + b, 0) / dpdValues.length) : null,
    matured: matured.length,
    maturedOnTime,
    repeatEligible,
    repeatHit,
    lateCharges: sum(rows, (row) => row.penalty),
  };
}

function kpi(id, label, group, unit, formula, value, naReason) {
  return {
    id,
    label,
    group,
    unit,
    formula,
    value: naReason ? null : value,
    previousValue: null,
    delta: null,
    naReason: naReason || null,
  };
}

function moneyKpi(id, label, group, formula, value) {
  return kpi(id, label, group, 'amount', formula, round2(value), null);
}

function countKpi(id, label, group, formula, value) {
  return kpi(id, label, group, 'count', formula, value, null);
}

function rateKpi(id, label, group, formula, part, whole) {
  const result = rate(part, whole);
  return kpi(id, label, group, 'percent', formula, result.value, result.naReason);
}

function daysKpi(id, label, group, formula, total, count) {
  if (!(count > 0)) return kpi(id, label, group, 'days', formula, null, NO_DENOM);
  return kpi(id, label, group, 'days', formula, round1(total / count), null);
}

function naKpi(id, label, group, unit, formula, reason) {
  return kpi(id, label, group, unit, formula, null, reason);
}

function applyDelta(current, previous) {
  if (!previous) return current;
  const prevById = new Map(previous.map((row) => [row.id, row]));
  return current.map((row) => {
    const prev = prevById.get(row.id);
    if (!prev || row.value == null || prev.value == null || row.naReason) return row;
    const delta = row.unit === 'amount' ? round2(row.value - prev.value) : round1(row.value - prev.value);
    return { ...row, previousValue: prev.value, delta };
  });
}

function buildKpis(stats, context) {
  const {
    asOn, from, to, recovery, bounce, ptp, followUp, agent, expectedValue, accuracy, wape,
  } = context;
  const dueTodayRows = context.operational.filter((row) => row.dueDate === asOn && row.unpaid > PAID_EPS);
  const monthRows = context.operational.filter((row) => row.dueDate >= `${asOn.slice(0, 7)}-01` && row.dueDate <= monthEnd(asOn) && row.unpaid > PAID_EPS);
  const horizonRows = context.horizonRows;
  return [
    moneyKpi('scheduled', 'Total scheduled repayment', 'efficiency', FORMULA.scheduled, stats.scheduled),
    moneyKpi('collected', 'Total amount collected', 'efficiency', FORMULA.collected, stats.collected),
    rateKpi('efficiency', 'Collection efficiency', 'efficiency', FORMULA.efficiency, stats.collected, stats.scheduled),
    moneyKpi('outstanding', 'Outstanding scheduled amount', 'efficiency', FORMULA.outstanding, stats.outstanding),
    rateKpi('emiRate', 'EMI collection rate', 'efficiency', FORMULA.emiRate, stats.fully, stats.count),
    rateKpi('partialRate', 'Partial payment rate', 'efficiency', FORMULA.partialRate, stats.partial, stats.count),
    rateKpi('onTimeRate', 'On-time collection rate', 'efficiency', FORMULA.onTimeRate, stats.onTime, stats.count),
    naKpi('targetAchievement', 'Collection target achievement', 'unavailable', 'percent', FORMULA.target, NO_TARGET),
    naKpi('targetVariance', 'Collection target variance', 'unavailable', 'amount', FORMULA.target, NO_TARGET),
    naKpi('targetVariancePct', 'Collection target variance %', 'unavailable', 'percent', FORMULA.target, NO_TARGET),
    moneyKpi('dueToday', 'Repayment due today', 'dues', FORMULA.dueToday, sum(dueTodayRows, (row) => row.unpaid)),
    countKpi('dueTodayCount', 'Installments due today', 'dues', 'Distinct unpaid installments due on the as-on date.', dueTodayRows.length),
    moneyKpi('dueMonth', 'Unpaid due this month', 'dues', FORMULA.dueMonth, sum(monthRows, (row) => row.unpaid)),
    moneyKpi('upcoming', `Upcoming ${context.horizonDays} days`, 'dues', FORMULA.upcoming, sum(horizonRows, (row) => row.unpaid)),
    countKpi('upcomingCount', `Installments in the next ${context.horizonDays} days`, 'dues', 'Distinct unpaid installments inside the horizon.', horizonRows.length),
    moneyKpi('overdueAmount', 'Overdue repayment amount', 'overdue', FORMULA.overdueAmount, sum(stats.overdueRows, (row) => row.unpaid)),
    rateKpi('overdueAccounts', 'Overdue account rate', 'overdue', FORMULA.overdueAccounts, stats.overdueLoans, stats.activeLoans),
    rateKpi('overdueInstallments', 'Overdue installment rate', 'overdue', FORMULA.overdueInstallments, stats.overdueRows.length, stats.count),
    daysKpi('avgDpd', 'Average days past due', 'overdue', FORMULA.avgDpd, stats.avgDpd == null ? 0 : stats.avgDpd * Math.max(stats.overdueLoans, 0), stats.overdueLoans),
    rateKpi('recovery', 'Overdue recovery rate', 'overdue', FORMULA.recovery, recovery.recovered, recovery.opening),
    rateKpi('bounceRate', 'EMI bounce rate', 'bounce', FORMULA.bounceRate, bounce.failed, bounce.eligible),
    moneyKpi('failedAmount', 'Failed payment amount', 'bounce', FORMULA.failedAmount, bounce.failedAmount),
    rateKpi('successRate', 'Payment success rate', 'bounce', FORMULA.successRate, bounce.success, bounce.eligible),
    rateKpi('bounceRecovery', 'Bounce recovery rate', 'bounce', FORMULA.bounceRecovery, bounce.recovered, bounce.failedAmount),
    rateKpi('ptpRate', 'PTP fulfillment rate', 'ptp', FORMULA.ptpRate, ptp.kept, ptp.evaluated),
    rateKpi('ptpAmount', 'PTP amount fulfillment', 'ptp', FORMULA.ptpAmount, ptp.collected, ptp.promised),
    rateKpi('ptpBroken', 'Broken PTP rate', 'ptp', FORMULA.ptpBroken, ptp.broken, ptp.evaluated),
    rateKpi('agentEfficiency', 'Agent collection efficiency', 'agent', FORMULA.agentEfficiency, agent.collected, agent.scheduled),
    naKpi('agentTarget', 'Agent target achievement', 'unavailable', 'percent', FORMULA.target, NO_TARGET),
    rateKpi('accountsContacted', 'Accounts contacted', 'agent', FORMULA.accountsContacted, agent.contacted, agent.assignedLoans),
    agent.agents > 0
      ? moneyKpi('perAgent', 'Collection per agent', 'agent', FORMULA.perAgent, agent.collected / agent.agents)
      : naKpi('perAgent', 'Collection per agent', 'agent', 'amount', FORMULA.perAgent, NO_DENOM),
    naKpi('costPerCollection', 'Cost per collection', 'unavailable', 'amount', FORMULA.cost, NO_COST),
    daysKpi('avgDelay', 'Average repayment delay', 'behavior', FORMULA.avgDelay, settledDelay(stats.settled), stats.settled.length),
    rateKpi('reliability', 'Repayment reliability', 'behavior', FORMULA.reliability, stats.maturedOnTime, stats.matured),
    rateKpi('repeatDelinquency', 'Repeat delinquency rate', 'behavior', FORMULA.repeatDelinquency, stats.repeatHit, stats.repeatEligible),
    expectedValue.naReason
      ? naKpi('expected', 'Expected collections', 'forecast', 'amount', FORMULA.expected, expectedValue.naReason)
      : moneyKpi('expected', 'Expected collections', 'forecast', FORMULA.expected, expectedValue.value),
    accuracy.naReason
      ? naKpi('forecastAccuracy', 'Forecast accuracy', 'forecast', 'percent', FORMULA.accuracy, accuracy.naReason)
      : kpi('forecastAccuracy', 'Forecast accuracy', 'forecast', 'percent', FORMULA.accuracy, accuracy.value, null),
    wape.naReason
      ? naKpi('wape', 'Forecast WAPE', 'forecast', 'percent', FORMULA.wape, wape.naReason)
      : kpi('wape', 'Forecast WAPE', 'forecast', 'percent', FORMULA.wape, wape.value, null),
    rateKpi('followUps', 'Follow-up completion', 'agent', FORMULA.followUps, followUp.completed, followUp.due),
    daysKpi('timeToCollect', 'Average time to collect', 'behavior', FORMULA.timeToCollect, lateSettledDelay(stats.lateSettled), stats.lateSettled.length),
  ];
}

function settledDelay(rows) {
  return rows.reduce((acc, row) => acc + num(row.lateDays), 0);
}

function lateSettledDelay(rows) {
  return rows.reduce((acc, row) => acc + num(row.lateDays), 0);
}

function bounceStats(attempts, rows, from, to) {
  const eligible = (attempts || []).filter((row) => {
    const date = isoDate(row.attemptDate);
    const outcome = String(row.outcome || '');
    return date && inRange(date, from, to) && (outcome === 'failed' || outcome === 'success');
  });
  const failed = eligible.filter((row) => row.outcome === 'failed');
  const success = eligible.filter((row) => row.outcome === 'success');
  const byInstallment = new Map();
  for (const row of failed) {
    const key = row.repaymentId != null ? `r:${row.repaymentId}` : `l:${row.loanId}`;
    if (!byInstallment.has(key)) byInstallment.set(key, { amount: 0, firstDate: row.attemptDate, repaymentId: row.repaymentId, loanId: row.loanId });
    const bucket = byInstallment.get(key);
    bucket.amount = round2(bucket.amount + num(row.amount));
    if (row.attemptDate < bucket.firstDate) bucket.firstDate = row.attemptDate;
  }
  let recovered = 0;
  const rowById = new Map(rows.map((row) => [row.repaymentId, row]));
  for (const bucket of byInstallment.values()) {
    const inst = bucket.repaymentId != null ? rowById.get(bucket.repaymentId) : null;
    const targets = inst ? [inst] : rows.filter((row) => row.loanId === bucket.loanId);
    let got = 0;
    for (const target of targets) {
      for (const line of target.allocations) {
        if (line.paymentDate > bucket.firstDate) got += line.amount;
      }
    }
    recovered += Math.min(bucket.amount, round2(got));
  }
  return {
    eligible: eligible.length,
    failed: failed.length,
    success: success.length,
    failedAmount: round2(failed.reduce((acc, row) => acc + num(row.amount), 0)),
    recovered: round2(recovered),
  };
}

function ptpStats(ptps, rows, from, to, asOn) {
  const allocations = rows.flatMap((row) => row.allocations.map((line) => ({ ...line, loanId: row.loanId })));
  const collectedById = ptpAmounts(ptps || [], allocations, asOn);
  let kept = 0;
  let broken = 0;
  let promised = 0;
  let collected = 0;
  const brokenRows = [];
  for (const raw of ptps || []) {
    const promiseDate = isoDate(raw.promiseDate);
    if (!promiseDate || !inRange(promiseDate, from, to)) continue;
    const status = String(raw.status || '').toLowerCase();
    if (status === 'cancelled') continue;
    if (promiseDate > asOn && status === 'pending') continue;
    const fulfilled = status === 'kept';
    const missed = status === 'broken' || (status === 'pending' && promiseDate <= asOn);
    if (!fulfilled && !missed) continue;
    if (fulfilled) kept += 1;
    if (missed) {
      broken += 1;
      brokenRows.push(raw);
    }
    promised = round2(promised + num(raw.promiseAmount));
    collected = round2(collected + num(collectedById.get(raw.id)));
  }
  return { kept, broken, evaluated: kept + broken, promised, collected, brokenRows };
}

function followStats(followUps, loanIds, from, to, asOn) {
  let completed = 0;
  let due = 0;
  const contacted = new Set();
  const pendingByAgent = new Map();
  for (const raw of followUps || []) {
    if (!loanIds.has(raw.loanId)) continue;
    const date = isoDate(raw.followUpDate);
    const status = String(raw.status || '').toLowerCase();
    if (status === 'completed' && date && inRange(date, from, to)) contacted.add(raw.loanId);
    if (!date || !inRange(date, from, to) || date > asOn) {
      if (status === 'pending' && date && date <= asOn && loanIds.has(raw.loanId)) {
        const key = raw.agentName || 'Unassigned';
        pendingByAgent.set(key, (pendingByAgent.get(key) || 0) + 1);
      }
      continue;
    }
    if (status === 'cancelled') continue;
    if (status === 'completed') {
      completed += 1;
      due += 1;
    } else if (status === 'pending') {
      due += 1;
      const key = raw.agentName || 'Unassigned';
      pendingByAgent.set(key, (pendingByAgent.get(key) || 0) + 1);
    }
  }
  return { completed, due, contacted: contacted.size, pendingByAgent };
}

function trendOf(rows, grain) {
  const buckets = new Map();
  for (const row of rows) {
    if (!(row.amount > 0)) continue;
    const key = grainKey(row.dueDate, grain);
    if (!buckets.has(key)) buckets.set(key, { period: key, scheduled: 0, collected: 0 });
    const bucket = buckets.get(key);
    bucket.scheduled = round2(bucket.scheduled + row.amount);
    bucket.collected = round2(bucket.collected + Math.min(row.allocated, row.amount));
  }
  return [...buckets.values()].sort((a, b) => String(a.period).localeCompare(String(b.period)));
}

function exposureOf(rows) {
  return DPD_BUCKETS.map((bucket) => {
    const matched = rows.filter((row) => row.dpdBucket === bucket.id);
    return {
      bucket: bucket.id,
      label: bucket.label,
      amount: sum(matched, (row) => row.unpaid),
      loans: distinct(matched, (row) => row.loanId),
    };
  });
}

function groupEfficiency(rows, keyFn, labelFn) {
  const groups = new Map();
  for (const row of rows) {
    if (!(row.amount > 0)) continue;
    const key = keyFn(row);
    if (!groups.has(key)) groups.set(key, { key, label: labelFn(row), scheduled: 0, collected: 0, loans: new Set() });
    const group = groups.get(key);
    group.scheduled = round2(group.scheduled + row.amount);
    group.collected = round2(group.collected + Math.min(row.allocated, row.amount));
    group.loans.add(row.loanId);
  }
  return [...groups.values()]
    .map((group) => ({
      key: group.key,
      label: group.label,
      scheduled: group.scheduled,
      collected: group.collected,
      efficiency: group.scheduled > 0 ? round1((group.collected / group.scheduled) * 100) : null,
      loans: group.loans.size,
    }))
    .sort((a, b) => b.scheduled - a.scheduled || String(a.label).localeCompare(String(b.label)));
}

function recordOf(row, nextDue) {
  return {
    repaymentId: row.repaymentId,
    loanId: row.loanId,
    customerName: row.customerName || null,
    customerCode: row.customerCode || null,
    loanAccount: row.loanAccount || null,
    agentId: row.agentId,
    agentName: row.agentName || null,
    state: row.state || null,
    loanType: row.loanType,
    dueDate: row.dueDate,
    emiAmount: row.amount,
    status: row.status,
    tone: row.tone,
    dpd: row.dpd,
    outstanding: row.unpaid,
    overdueAmount: row.overdueAmount,
    nextDueDate: nextDue || null,
    allocated: round2(Math.min(row.allocated, row.amount)),
    paymentMode: row.paymentModes[0] || null,
    timing: row.timing,
  };
}

function sortRows(rows, sort, dir) {
  const sign = dir === 'desc' ? -1 : 1;
  const pickers = {
    customerName: (row) => row.customerName || '',
    loanAccount: (row) => row.loanAccount || '',
    dueDate: (row) => row.dueDate || '',
    emiAmount: (row) => row.emiAmount,
    status: (row) => row.status || '',
    dpd: (row) => row.dpd,
    outstanding: (row) => row.outstanding,
    overdueAmount: (row) => row.overdueAmount,
    agentName: (row) => row.agentName || '',
  };
  const pick = pickers[sort] || pickers.dueDate;
  return rows.slice().sort((a, b) => {
    const av = pick(a);
    const bv = pick(b);
    if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * sign || String(a.loanAccount).localeCompare(String(b.loanAccount));
    return String(av).localeCompare(String(bv)) * sign || String(a.loanAccount).localeCompare(String(b.loanAccount));
  });
}

function queue(rows, limit = 8) {
  return rows.slice(0, limit);
}

function forecastFor(horizonRows, onTimeRate, scheduled, collected, trend, priorOnTime) {
  const unpaid = sum(horizonRows, (row) => row.unpaid);
  const expectedValue = onTimeRate == null
    ? { value: null, naReason: 'No matured installments to estimate a collection rate' }
    : { value: round2(unpaid * (onTimeRate / 100)), naReason: null };
  let accuracy = { value: null, naReason: 'No prior on-time rate to forecast from' };
  let wape = { value: null, naReason: 'No prior on-time rate to forecast from' };
  if (priorOnTime != null) {
    const forecastTotal = round2(scheduled * (priorOnTime / 100));
    if (!(collected > 0)) {
      accuracy = { value: null, naReason: 'Actual collections are zero', absoluteError: round2(Math.abs(forecastTotal - collected)) };
      wape = { value: null, naReason: 'Actual collections are zero' };
    } else {
      accuracy = { value: round1((1 - Math.abs(forecastTotal - collected) / collected) * 100), naReason: null };
      let abs = 0;
      let actual = 0;
      for (const bucket of trend) {
        const forecast = bucket.scheduled * (priorOnTime / 100);
        abs += Math.abs(forecast - bucket.collected);
        actual += bucket.collected;
      }
      wape = actual > 0
        ? { value: round1((abs / actual) * 100), naReason: null }
        : { value: null, naReason: 'Actual collections are zero' };
    }
  }
  return { expectedValue, accuracy, wape };
}

function reminderCounts(reminders, from, to) {
  const counts = { beforeDue: 0, dueDate: 0, afterMiss: 0, total: 0 };
  for (const raw of reminders || []) {
    const date = isoDate(raw.sentDate);
    if (date && !inRange(date, from, to)) continue;
    const type = String(raw.reminderType || '');
    counts.total += 1;
    if (type === 'pre_due_3_days' || type === 'pre_due_1_day') counts.beforeDue += 1;
    else if (type === 'due_date') counts.dueDate += 1;
    else if (type.startsWith('overdue')) counts.afterMiss += 1;
  }
  return counts;
}

function resolvePeriod(asOn, filters) {
  const preset = String(filters.preset || '').toLowerCase();
  if (filters.fromDate && filters.toDate) return { from: filters.fromDate, to: filters.toDate, preset: preset || 'custom' };
  if (preset === 'today') return { from: asOn, to: asOn, preset };
  if (preset === 'tomorrow') {
    const day = addDays(asOn, 1);
    return { from: day, to: day, preset };
  }
  if (preset === 'this_week') return { from: weekStart(asOn), to: addDays(weekStart(asOn), 6), preset };
  if (preset === 'overdue') return { from: '2000-01-01', to: addDays(asOn, -1), preset };
  if (preset === 'next_7') return { from: addDays(asOn, 1), to: addDays(asOn, 7), preset };
  if (preset === 'next_15') return { from: addDays(asOn, 1), to: addDays(asOn, 15), preset };
  if (preset === 'next_30') return { from: addDays(asOn, 1), to: addDays(asOn, 30), preset };
  return { from: `${asOn.slice(0, 7)}-01`, to: monthEnd(asOn), preset: preset || 'this_month' };
}

function previousWindow(from, to) {
  const span = daysBetween(from, to) + 1;
  if (span <= 0 || span > MAX_COMPARE_DAYS) return null;
  const prevTo = addDays(from, -1);
  const prevFrom = addDays(prevTo, -(span - 1));
  return { from: prevFrom, to: prevTo };
}

function sliceRecords(rows, page, pageSize, exportAll) {
  const total = rows.length;
  if (exportAll) return { rows, total, page: 1, pageSize: total, totalPages: 1 };
  const size = Math.min(50, Math.max(1, num(pageSize) || 25));
  const current = Math.max(1, num(page) || 1);
  const totalPages = Math.max(1, Math.ceil(total / size));
  const start = (Math.min(current, totalPages) - 1) * size;
  return { rows: rows.slice(start, start + size), total, page: Math.min(current, totalPages), pageSize: size, totalPages };
}

function nextDueByLoan(rows, asOn) {
  const map = new Map();
  for (const row of rows) {
    if (row.unpaid <= PAID_EPS || row.dueDate < asOn) continue;
    const prev = map.get(row.loanId);
    if (!prev || row.dueDate < prev) map.set(row.loanId, row.dueDate);
  }
  return map;
}

function buildView(allocated, source, period, asOn, priorOnTime) {
  const filters = source.filters || {};
  const horizonDays = [7, 15, 30].includes(num(filters.horizonDays)) ? num(filters.horizonDays) : 7;
  const grain = ['day', 'week', 'month', 'quarter'].includes(filters.grain) ? filters.grain : 'month';
  const enriched = allocated.map((row) => {
    const visibleAllocations = row.allocations.filter((line) => line.paymentDate <= asOn);
    const copy = { ...row, allocations: visibleAllocations, allocated: 0, settlementDate: null };
    recomputeSettlement(copy);
    return enrich(copy, asOn);
  });
  const operational = enriched.filter((row) => scopeMatch(row, filters));
  const cohort = operational.filter((row) => inRange(row.dueDate, period.from, period.to) && matchesFilters(row, filters, period.from, period.to, asOn));
  const stats = measureCohort(cohort, { asOn });
  const opening = openingOverdue(source.installments, (source.receipts || []).filter((row) => isoDate(row.paymentDate) && isoDate(row.paymentDate) <= asOn), period.from);
  const recovery = {
    opening: opening.balance,
    recovered: recoveredInPeriod(enriched, opening.map, period.from, period.to > asOn ? asOn : period.to),
  };
  const bounce = bounceStats(source.attempts, enriched, period.from, period.to > asOn ? asOn : period.to);
  const ptp = ptpStats(source.ptps, operational, period.from, period.to, asOn);
  const loanIds = new Set(cohort.map((row) => row.loanId));
  const followUp = followStats(source.followUps, loanIds, period.from, period.to, asOn);
  const assigned = cohort.filter((row) => row.agentId != null);
  const agent = {
    scheduled: sum(assigned.filter((row) => row.amount > 0), (row) => row.amount),
    collected: sum(assigned.filter((row) => row.amount > 0), (row) => Math.min(row.allocated, row.amount)),
    assignedLoans: distinct(assigned, (row) => row.loanId),
    contacted: followUp.contacted,
    agents: distinct(assigned, (row) => row.agentId),
  };
  const horizonEnd = addDays(asOn, horizonDays);
  const horizonRows = operational.filter((row) => row.unpaid > PAID_EPS && row.dueDate > asOn && row.dueDate <= horizonEnd);
  const maturedPool = operational.filter((row) => row.dueDate <= asOn && row.amount > 0);
  const onTimeRate = maturedPool.length ? round1((maturedPool.filter((row) => row.onTime).length / maturedPool.length) * 100) : null;
  const trend = trendOf(cohort, grain);
  const forecast = forecastFor(horizonRows, onTimeRate, stats.scheduled, stats.collected, trend, priorOnTime);
  const horizons = [7, 15, 30].map((days) => {
    const end = addDays(asOn, days);
    const slice = operational.filter((row) => row.unpaid > PAID_EPS && row.dueDate > asOn && row.dueDate <= end);
    const unpaid = sum(slice, (row) => row.unpaid);
    return {
      days,
      count: slice.length,
      unpaid,
      expected: onTimeRate == null ? null : round2(unpaid * (onTimeRate / 100)),
    };
  });
  const nextDue = nextDueByLoan(enriched, asOn);
  const records = cohort.map((row) => recordOf(row, nextDue.get(row.loanId)));
  const operationalRecords = operational.map((row) => recordOf(row, nextDue.get(row.loanId)));
  const highRiskIds = new Set();
  const lateLoans = new Set(enriched.filter((row) => row.lateDays > 0 || row.dpd > 0).map((row) => row.loanId));
  const brokenLoans = new Set((ptp.brokenRows || []).map((row) => row.loanId));
  for (const row of operational) {
    if (row.unpaid > PAID_EPS && row.dueDate >= asOn && row.dueDate <= addDays(asOn, 7) && (lateLoans.has(row.loanId) || brokenLoans.has(row.loanId))) {
      highRiskIds.add(row.repaymentId);
    }
  }
  return {
    stats,
    kpis: buildKpis(stats, {
      asOn,
      from: period.from,
      to: period.to,
      recovery,
      bounce,
      ptp,
      followUp,
      agent,
      expectedValue: forecast.expectedValue,
      accuracy: forecast.accuracy,
      wape: forecast.wape,
      operational,
      horizonRows,
      horizonDays,
    }),
    onTimeRate,
    trend,
    dpdExposure: exposureOf(cohort),
    byAgent: groupEfficiency(cohort, (row) => row.agentId == null ? 'unassigned' : String(row.agentId), (row) => row.agentName || 'Unassigned'),
    byLoanType: groupEfficiency(cohort, (row) => row.loanType, (row) => row.loanType),
    forecast: { ...forecast, horizons, onTimeRate, assumption: FORMULA.expected },
    bounce,
    ptp,
    queues: {
      dueToday: queue(operationalRecords.filter((row) => row.dueDate === asOn && row.outstanding > 0)),
      dueNext7: queue(operationalRecords.filter((row) => row.dueDate > asOn && row.dueDate <= addDays(asOn, 7) && row.outstanding > 0)),
      critical: queue(operationalRecords.filter((row) => row.tone === 'critical').sort((a, b) => b.dpd - a.dpd || b.overdueAmount - a.overdueAmount)),
      highRisk: queue(operationalRecords.filter((row) => highRiskIds.has(row.repaymentId))),
      brokenPtp: queue((ptp.brokenRows || []).map((row) => ({
        id: row.id,
        loanId: row.loanId,
        promiseDate: isoDate(row.promiseDate),
        promiseAmount: round2(row.promiseAmount),
        customerName: row.customerName || null,
        loanAccount: row.loanAccount || null,
      }))),
      agentFollowUps: [...followUp.pendingByAgent.entries()].map(([agentName, pending]) => ({ agentName, pending })),
    },
    reminders: reminderCounts(source.reminders, period.from, period.to > asOn ? asOn : period.to),
    records,
    options: {
      states: [...new Set(enriched.map((row) => row.state).filter(Boolean))].sort(),
      agents: [...new Map(enriched.filter((row) => row.agentId != null).map((row) => [row.agentId, row.agentName || `Agent ${row.agentId}`])).entries()]
        .map(([id, name]) => ({ id, name }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      paymentModes: [...new Set(enriched.flatMap((row) => row.paymentModes))].sort(),
    },
  };
}

function buildCollectionDashboard(input = {}) {
  const asOn = isoDate(input.asOnDate);
  if (!asOn) {
    const error = new Error('as_on_date must be YYYY-MM-DD');
    error.statusCode = 400;
    throw error;
  }
  const filters = input.filters || {};
  const period = resolvePeriod(asOn, {
    ...filters,
    fromDate: isoDate(filters.fromDate),
    toDate: isoDate(filters.toDate),
  });
  if (period.from > period.to) {
    const error = new Error('from_date cannot be after to_date');
    error.statusCode = 400;
    throw error;
  }
  const receipts = (input.receipts || []).filter((row) => {
    const date = isoDate(row.paymentDate);
    return date && date <= asOn;
  });
  const source = { ...input, receipts, filters };
  const allocated = allocate(input.installments, receipts);
  const previous = previousWindow(period.from, period.to);
  const priorView = previous
    ? buildView(allocated, source, previous, previous.to, null)
    : null;
  const current = buildView(allocated, source, period, asOn, priorView ? priorView.onTimeRate : null);
  const kpis = applyDelta(current.kpis, priorView ? priorView.kpis : null);
  const page = sliceRecords(
    sortRows(current.records, filters.sort || 'dueDate', filters.sortDir === 'desc' ? 'desc' : 'asc'),
    filters.page,
    filters.pageSize,
    filters.exportAll === true
  );
  return {
    rules: {
      timezone: 'Asia/Kolkata',
      gracePeriodDays: 0,
      asOnDate: asOn,
      periodFrom: period.from,
      periodTo: period.to,
      preset: period.preset,
      previousFrom: previous ? previous.from : null,
      previousTo: previous ? previous.to : null,
      generatedAt: input.generatedAt || null,
      cohort: 'An installment is in the reporting period when its due date falls in the selected range. Collections against older overdue installments are overdue recovery, not collection efficiency.',
      collected: FORMULA.collected,
      grace: 'Grace period is 0 days. An installment is overdue the day after its due date when its unpaid balance is still above zero.',
      unavailable: [NO_TARGET, NO_COST, 'Loans have no branch. Geography uses the customer state. Ownership uses the single assigned collection agent.'],
    },
    kpis,
    comparison: previous,
    trend: current.trend,
    dpdExposure: current.dpdExposure,
    byAgent: current.byAgent,
    byLoanType: current.byLoanType,
    forecast: {
      assumption: current.forecast.assumption,
      onTimeRate: current.forecast.onTimeRate,
      horizons: current.forecast.horizons,
      absoluteError: current.forecast.accuracy.absoluteError == null ? null : current.forecast.accuracy.absoluteError,
    },
    bounce: {
      failed: current.bounce.failed,
      success: current.bounce.success,
      eligible: current.bounce.eligible,
      failedAmount: current.bounce.failedAmount,
      recovered: current.bounce.recovered,
    },
    ptp: {
      kept: current.ptp.kept,
      broken: current.ptp.broken,
      evaluated: current.ptp.evaluated,
      promised: current.ptp.promised,
      collected: current.ptp.collected,
    },
    queues: current.queues,
    reminders: current.reminders,
    options: current.options,
    records: page.rows,
    meta: {
      total: page.total,
      page: page.page,
      pageSize: page.pageSize,
      totalPages: page.totalPages,
      scheduled: current.stats.scheduled,
      collected: current.stats.collected,
      outstanding: current.stats.outstanding,
      lateCharges: current.stats.lateCharges,
    },
  };
}

module.exports = {
  allocate,
  buildCollectionDashboard,
  DPD_BUCKETS,
  FORMULA,
};
