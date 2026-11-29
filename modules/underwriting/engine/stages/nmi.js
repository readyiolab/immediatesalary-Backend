const { toPaise, applyFraction } = require('../money');
const { diffDays } = require('../../features/historyFeatures');

function pickHaircut(table, regularity, months) {
  if (!Array.isArray(table) || !table.length) return null;
  const rows = [...table].sort(
    (a, b) => Number(b.min_regularity) - Number(a.min_regularity)
      || Number(b.min_months) - Number(a.min_months)
  );
  const reg = Number(regularity || 0);
  const observed = Number(months || 0);
  for (const row of rows) {
    if (reg >= Number(row.min_regularity) && observed >= Number(row.min_months)) {
      return Number(row.multiplier);
    }
  }
  return null;
}

function clampTenure(raw, minDays, maxDays) {
  if (raw == null || minDays == null || maxDays == null) return null;
  return Math.min(Number(maxDays), Math.max(Number(minDays), raw));
}

function runNmi(features, availability, policy) {
  const table = policy?.params?.haircut_table;
  const regularityKnown = availability.salary_regularity_score === 'mapped';
  const monthsKnown = availability.salary_months_detected === 'mapped';
  const salaryKnown = availability.salary_credit_amt === 'mapped';
  const haircut = regularityKnown && monthsKnown
    ? pickHaircut(table, features.salary_regularity_score, features.salary_months_detected)
    : null;
  const salaryPaise = salaryKnown ? toPaise(features.salary_credit_amt) : null;
  const nmiPaise = salaryPaise != null && haircut != null
    ? applyFraction(salaryPaise, haircut)
    : null;

  const predicted = features.predicted_next_salary_date;
  const disbursal = features.disbursal_date;
  const rawTenure = availability.predicted_next_salary_date === 'mapped'
    ? diffDays(disbursal, predicted)
    : null;
  const tenureDays = policy
    ? clampTenure(rawTenure, policy.min_tenure_days, policy.max_tenure_days)
    : null;

  return {
    haircut,
    nmiPaise,
    salaryPaise,
    rawTenure,
    tenureDays,
  };
}

module.exports = { runNmi, pickHaircut, clampTenure };
