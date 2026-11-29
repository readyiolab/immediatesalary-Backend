const { toPaise, floorToStep, capSalaryPct, applyFraction } = require('../money');

const CAP_ORDER = ['SALARY_PCT', 'OBLIGATION', 'PRODUCT', 'LADDER', 'BALANCE', 'NTC', 'TICKET'];

function selectPolicy(rows, band, employmentType) {
  // Product is salaried-only: prefer salaried policy, then any, then requested type for legacy rows.
  const wanted = String(employmentType || 'salaried').toLowerCase();
  return (rows || []).find((row) => row.band === band && row.employment_type === 'salaried')
    || (rows || []).find((row) => row.band === band && row.employment_type === 'any')
    || (rows || []).find((row) => row.band === band && row.employment_type === wanted)
    || null;
}

function ladderLimit(rows, completedLoans) {
  if (!rows?.length) return null;
  const completed = Number(completedLoans || 0);
  const eligible = rows.filter((row) => Number(row.completed_loans) <= completed);
  if (!eligible.length) return null;
  eligible.sort((a, b) => Number(b.completed_loans) - Number(a.completed_loans));
  return toPaise(eligible[0].max_limit);
}

function existingObligations(features, availability) {
  const crif = availability.total_obligation_emi === 'mapped' ? Number(features.total_obligation_emi) : null;
  const aa = availability.aa_monthly_loan_debits === 'mapped' ? Number(features.aa_monthly_loan_debits) : null;
  if (crif == null && aa == null) return null;
  return (crif || 0) + (aa || 0);
}

function runLimit(features, availability, policy, ladderRows, nmiPaise) {
  if (!policy || nmiPaise == null) {
    return { capsPaise: {}, limitPaise: null, binding: null, stepPaise: null };
  }
  const caps = {};
  caps.SALARY_PCT = capSalaryPct(
    nmiPaise,
    policy.pct_of_salary,
    policy.processing_fee_pct,
    policy.fee_in_burden
  );
  const obligations = existingObligations(features, availability);
  if (obligations != null) {
    const room = applyFraction(nmiPaise, policy.max_total_obligation_pct) - toPaise(obligations);
    caps.OBLIGATION = Math.max(0, room);
  }
  caps.PRODUCT = toPaise(policy.product_max);
  const ladder = ladderLimit(ladderRows, features.completed_loans);
  if (ladder != null) caps.LADDER = ladder;
  if (policy.balance_multiplier != null && availability.avg_eod_balance === 'mapped') {
    caps.BALANCE = applyFraction(toPaise(features.avg_eod_balance), policy.balance_multiplier);
  }
  if (Number(features.is_ntc) === 1 && policy.ntc_cap != null && availability.is_ntc === 'mapped') {
    caps.NTC = toPaise(policy.ntc_cap);
  }
  caps.TICKET = toPaise(policy.max_ticket);

  let binding = null;
  let minPaise = null;
  for (const name of CAP_ORDER) {
    if (caps[name] == null) continue;
    if (minPaise == null || caps[name] < minPaise) {
      minPaise = caps[name];
      binding = name;
    }
  }
  const stepPaise = toPaise(policy.limit_step);
  const limitPaise = minPaise == null ? null : floorToStep(Math.max(0, minPaise), stepPaise);
  return { capsPaise: caps, limitPaise, binding, stepPaise };
}

module.exports = { runLimit, selectPolicy, ladderLimit };
