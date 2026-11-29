/**
 * Salary variables from a mapped AA type1 report.
 * Regularity is a statistic (coverage and day-of-month spread), not a credit cutoff.
 */

const { indiaCivilDate } = require('../../../utils/date/indiaCalendar');

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) return (sorted[mid - 1] + sorted[mid]) / 2;
  return sorted[mid];
}

function stddev(values) {
  if (values.length < 2) return 0;
  const mean = values.reduce((s, n) => s + n, 0) / values.length;
  const variance = values.reduce((s, n) => s + (n - mean) ** 2, 0) / values.length;
  return Math.sqrt(variance);
}

function monthKey(dateStr) {
  return String(dateStr || '').slice(0, 7);
}

function tokens(value) {
  return String(value || '')
    .toUpperCase()
    .replace(/[^A-Z0-9 ]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 4 && !['PRIVATE', 'LIMITED', 'LTD', 'PVT', 'INDIA', 'SERVICES'].includes(t));
}

function clampDay(year, monthIndex, day) {
  const last = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
  return Math.min(day, last);
}

function predictNextSalaryDate(dayOfMonth, asOf) {
  if (!dayOfMonth) return null;
  const iso = indiaCivilDate(asOf);
  if (!iso) return null;
  let year = Number(iso.slice(0, 4));
  let month = Number(iso.slice(5, 7));
  const today = Number(iso.slice(8, 10));
  if (today > dayOfMonth) {
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  const day = clampDay(year, month - 1, dayOfMonth);
  const m = String(month).padStart(2, '0');
  const d = String(day).padStart(2, '0');
  return `${year}-${m}-${d}`;
}

function modeDay(days) {
  if (!days.length) return null;
  const counts = new Map();
  for (const day of days) counts.set(day, (counts.get(day) || 0) + 1);
  let best = null;
  let bestCount = -1;
  for (const [day, count] of counts) {
    if (count > bestCount || (count === bestCount && (best == null || day < best))) {
      best = day;
      bestCount = count;
    }
  }
  return best;
}

function employerMatch(transactions, companyName) {
  const needles = tokens(companyName);
  if (!needles.length || !transactions.length) return null;
  const matched = transactions.filter((tx) => {
    const narration = String(tx.narration || '').toUpperCase();
    return needles.some((token) => narration.includes(token));
  }).length;
  return matched >= Math.ceil(transactions.length / 2) ? 1 : 0;
}

function emptySalary() {
  return {
    salary_credit_amt: null,
    salary_months_detected: null,
    salary_day_of_month: null,
    salary_regularity_score: null,
    salary_variance_pct: null,
    employer_narration_match: null,
    predicted_next_salary_date: null,
  };
}

function aaSalaryFeatures({ available, salaryTransactions, companyName, asOf = new Date() }) {
  if (!available) return emptySalary();
  const txs = (salaryTransactions || [])
    .map((tx) => ({
      amount: Number(tx.amount),
      date: indiaCivilDate(tx.date) || '',
      narration: tx.narration || '',
    }))
    .filter((tx) => Number.isFinite(tx.amount) && tx.amount > 0 && tx.date);

  const byMonth = new Map();
  for (const tx of txs) {
    const key = monthKey(tx.date);
    if (!key) continue;
    const prev = byMonth.get(key) || { amount: 0, day: Number(tx.date.slice(8, 10)) };
    prev.amount += tx.amount;
    byMonth.set(key, prev);
  }
  const months = [...byMonth.keys()].sort();
  const recent = months.slice(-6);
  const monthlyAmounts = recent.map((key) => byMonth.get(key).amount);
  const days = recent.map((key) => byMonth.get(key).day).filter((d) => d >= 1 && d <= 31);
  const day = modeDay(days);
  const spread = stddev(days);
  const monthCoverage = Math.min(100, (recent.length / 6) * 100);
  const dayConsistency = Math.max(0, 100 - spread * 10);
  const mean = monthlyAmounts.length
    ? monthlyAmounts.reduce((s, n) => s + n, 0) / monthlyAmounts.length
    : 0;
  const variancePct = mean > 0 ? (stddev(monthlyAmounts) / mean) * 100 : null;

  return {
    salary_credit_amt: median(monthlyAmounts),
    salary_months_detected: recent.length,
    salary_day_of_month: day,
    salary_regularity_score: recent.length
      ? Math.round((monthCoverage + dayConsistency) / 2)
      : 0,
    salary_variance_pct: variancePct == null ? null : Math.round(variancePct * 100) / 100,
    employer_narration_match: employerMatch(txs, companyName),
    predicted_next_salary_date: predictNextSalaryDate(day, asOf),
  };
}

module.exports = {
  aaSalaryFeatures,
  median,
  predictNextSalaryDate,
  employerMatch,
};
