/**
 * Pure decision helpers — config-driven, no side effects.
 */

function classifyCibilBand(cibilReport, config) {
  const thresholds = config.cibil_thresholds || {};

  if (cibilReport?.bureau_pull_failed) {
    return 'unavailable';
  }

  if (cibilReport?.is_new_to_credit) {
    return thresholds.new_to_credit_allowed !== false ? 'ntc' : 'low';
  }

  const score = Number(cibilReport?.score);
  if (Number.isNaN(score)) {
    const code = Number(cibilReport?.provider_result_code);
    if (code === 102) return thresholds.new_to_credit_allowed !== false ? 'ntc' : 'low';
    return 'unavailable';
  }
  if (score < thresholds.reject_below) return 'low';
  if (score < thresholds.medium_min) return 'low';
  if (score < thresholds.excellent_min) return 'medium';
  return 'excellent';
}

function checkBureauRedFlags(cibilReport, config) {
  const flags = config.bureau_red_flags || {};

  if ((cibilReport?.dpd_90_count || 0) > (flags.max_dpd_90_count ?? 0)) {
    return { hit: true, reason: `90+ DPD count (${cibilReport.dpd_90_count}) exceeds max allowed` };
  }
  if ((cibilReport?.dpd_30_count || 0) > (flags.max_dpd_30_count ?? 2)) {
    return { hit: true, reason: `30+ DPD count (${cibilReport.dpd_30_count}) exceeds max allowed` };
  }
  if ((cibilReport?.active_loans_count || 0) > (flags.max_active_loans ?? 4)) {
    return { hit: true, reason: `Active loans (${cibilReport.active_loans_count}) — over-leveraged` };
  }
  if ((cibilReport?.enquiries_last_90_days || 0) > (flags.max_enquiries_last_90_days ?? 5)) {
    return { hit: true, reason: `Too many recent enquiries (${cibilReport.enquiries_last_90_days})` };
  }
  if (cibilReport?.has_settlement_or_writeoff) {
    return { hit: true, reason: 'Settlement or write-off found in lookback window' };
  }
  if (cibilReport?.has_active_npa) {
    return { hit: true, reason: 'Active NPA flag found' };
  }

  return { hit: false, reason: '' };
}

function isAaRequired(cibilBand, config) {
  const requiredBands = config.aa_rules?.required_for_bands || ['medium', 'low_exception'];
  const bandMap = {
    excellent: 'excellent',
    medium: 'medium',
    low: 'low_exception',
    ntc: 'low_exception',
    unavailable: 'low_exception',
  };
  return requiredBands.includes(bandMap[cibilBand]);
}

function assessAaCleanliness(aaReport, config) {
  const rules = config?.aa_rules || {};
  const bounceCount = aaReport?.bounce_count ?? 0;
  const negDays = aaReport?.negative_balance_days ?? 0;
  const avgBalance = aaReport?.avg_balance ?? 0;
  const salaryConsistency = aaReport?.salary_credit_consistency_pct ?? 0;
  const flagged = aaReport?.flagged_categories_found || [];
  const lenderSummary = aaReport?.lender_analysis?.summary || {};
  const stack30 = Number(lenderSummary.distinct_lenders_disbursing_30d) || 0;
  const ecsReturns = Number(lenderSummary.ecs_return_charges) || 0;
  const maxStack30 = rules.max_distinct_lenders_disbursing_30d ?? 3;
  const maxEcsReturns = rules.max_ecs_return_charges ?? 2;

  const isDirty =
    bounceCount > (rules.max_bounce_count ?? 3) ||
    negDays > (rules.max_negative_balance_days ?? 5) ||
    ecsReturns > maxEcsReturns;

  if (isDirty) {
    const dirtyBits = [`bounce_count=${bounceCount}`, `negative_balance_days=${negDays}`];
    if (ecsReturns > maxEcsReturns) dirtyBits.push(`ecs_return_charges=${ecsReturns}`);
    return {
      cleanliness: 'dirty',
      reason: dirtyBits.join(', '),
    };
  }

  const stackingBorderline = stack30 >= maxStack30;
  const isBorderline =
    avgBalance < (rules.min_avg_balance ?? 2000) ||
    salaryConsistency < (rules.min_salary_credit_consistency_pct ?? 70) ||
    flagged.length > 0 ||
    stackingBorderline;

  if (isBorderline) {
    const reasons = [];
    if (flagged.length) reasons.push(`flagged categories: ${flagged.join(', ')}`);
    if (avgBalance < (rules.min_avg_balance ?? 2000)) reasons.push(`low avg balance: ${avgBalance}`);
    if (salaryConsistency < (rules.min_salary_credit_consistency_pct ?? 70)) {
      reasons.push(`inconsistent income credit: ${salaryConsistency}%`);
    }
    if (stackingBorderline) {
      reasons.push(`lender stacking 30d: ${stack30} distinct disbursing lenders`);
    }
    return { cleanliness: 'borderline', reason: reasons.join('; ') };
  }

  return { cleanliness: 'clean', reason: 'all checks passed' };
}

function getLoanTerms(cibilBand, aaCleanliness, config) {
  const limits = config.loan_limits || {};
  if (cibilBand === 'excellent') return limits.excellent || {};
  if (cibilBand === 'medium' && aaCleanliness === 'clean') return limits.medium_clean_aa || {};
  if (cibilBand === 'medium' && aaCleanliness === 'borderline') return limits.medium_borderline_aa || {};
  return {};
}

function shouldHardRejectBeforeAa(state) {
  const { cibilBand, bureauRedFlagHit, cibilReport, breConfig } = state;
  if (bureauRedFlagHit) return true;
  const score = Number(cibilReport?.score);
  const rejectBelow = breConfig?.cibil_thresholds?.reject_below ?? 600;
  if (cibilBand === 'low' && !Number.isNaN(score) && score < rejectBelow) {
    return true;
  }
  return false;
}

module.exports = {
  classifyCibilBand,
  checkBureauRedFlags,
  isAaRequired,
  assessAaCleanliness,
  getLoanTerms,
  shouldHardRejectBeforeAa,
};
