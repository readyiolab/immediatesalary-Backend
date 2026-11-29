/**
 * Step-6 critical risk overrides — evaluated before scorecard blending.
 * Cannot be outvoted by a high composite score.
 * Only fires on features whose availability is mapped|derived.
 */

const DEFAULT_THRESHOLDS = {
  foir_manual_review: 0.55,
  payday_lender_count_manual_review: 3,
  salary_cv_manual_review: 0.4,
};

function available(availability, name) {
  return availability[name] === 'mapped' || availability[name] === 'derived';
}

function val(features, availability, name) {
  if (!available(availability, name)) return null;
  return features[name];
}

/**
 * @returns {{
 *   action: 'AUTO_DECLINE'|'MANUAL_REVIEW'|'PASS',
 *   reasons: string[],
 *   fired: Array<{code:string, action:string, reason:string}>
 * }}
 */
function evaluateCriticalOverrides(features = {}, availability = {}, config = {}) {
  const thr = { ...DEFAULT_THRESHOLDS, ...(config.critical_overrides || {}) };
  const fired = [];

  const collection = val(features, availability, 'collection_flag');
  const chronicOd = val(features, availability, 'chronic_overdraft_flag');
  const excessivePayday = val(features, availability, 'excessive_payday_flag');
  const fraudHigh = val(features, availability, 'fraud_high_severity_count');
  const circularHigh = val(features, availability, 'circular_high_risk_flag');
  const salaryGhost = val(features, availability, 'salary_ghost_flag');

  // AUTO-DECLINE
  if (collection === 1) {
    fired.push({
      code: 'OV-AD-COLLECTION',
      action: 'AUTO_DECLINE',
      reason: 'Active collection/recovery event flagged on bank statement',
    });
  }
  if (chronicOd === 1) {
    fired.push({
      code: 'OV-AD-OVERDRAFT',
      action: 'AUTO_DECLINE',
      reason: 'Chronic overdraft (days_negative_balance > 5)',
    });
  }
  if (excessivePayday === 1 && fraudHigh != null && fraudHigh > 0) {
    fired.push({
      code: 'OV-AD-PAYDAY-FRAUD',
      action: 'AUTO_DECLINE',
      reason: 'Excessive payday borrowing combined with high-severity fraud indicators',
    });
  }
  if (circularHigh === 1 && salaryGhost === 1) {
    fired.push({
      code: 'OV-AD-CIRCULAR-GHOST',
      action: 'AUTO_DECLINE',
      reason: 'High-severity circular transfers combined with salary ghost pattern',
    });
  }

  // MANUAL REVIEW
  const foir = val(features, availability, 'foir');
  const paydayLenders = val(features, availability, 'payday_loan_lender_count');
  const zeroSavings = val(features, availability, 'zero_savings_flag');
  const highFoir = val(features, availability, 'high_foir_flag');
  const salaryCv = val(features, availability, 'salary_cv');

  if (foir != null && foir > thr.foir_manual_review) {
    fired.push({
      code: 'OV-MR-FOIR',
      action: 'MANUAL_REVIEW',
      reason: `FOIR ${foir.toFixed(2)} exceeds ${thr.foir_manual_review}`,
    });
  }
  if (paydayLenders != null && paydayLenders > thr.payday_lender_count_manual_review) {
    fired.push({
      code: 'OV-MR-PAYDAY-LENDERS',
      action: 'MANUAL_REVIEW',
      reason: `Payday lender count ${paydayLenders} exceeds ${thr.payday_lender_count_manual_review}`,
    });
  }
  if (zeroSavings === 1 && highFoir === 1) {
    fired.push({
      code: 'OV-MR-ZERO-SAVE-FOIR',
      action: 'MANUAL_REVIEW',
      reason: 'Zero savings flag with high FOIR',
    });
  }
  if (salaryCv != null && salaryCv > thr.salary_cv_manual_review) {
    fired.push({
      code: 'OV-MR-SALARY-CV',
      action: 'MANUAL_REVIEW',
      reason: `Salary CV ${salaryCv.toFixed(2)} exceeds ${thr.salary_cv_manual_review}`,
    });
  }

  const declines = fired.filter((x) => x.action === 'AUTO_DECLINE');
  const reviews = fired.filter((x) => x.action === 'MANUAL_REVIEW');

  let action = 'PASS';
  if (declines.length) action = 'AUTO_DECLINE';
  else if (reviews.length) action = 'MANUAL_REVIEW';

  return {
    action,
    reasons: fired.map((x) => x.reason),
    fired,
  };
}

module.exports = {
  evaluateCriticalOverrides,
  DEFAULT_THRESHOLDS,
  available,
};
