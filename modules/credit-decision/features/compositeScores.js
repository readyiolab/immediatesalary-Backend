/**
 * Composite scores (features 276-285) and interaction features (286-295).
 */

const { num, flag01, safeDiv, setMapped } = require('./featureMath');

function clip01(v) {
  if (v == null || !Number.isFinite(v)) return null;
  return Math.max(0, Math.min(1, v));
}

function clip100(v) {
  if (v == null || !Number.isFinite(v)) return null;
  return Math.max(0, Math.min(100, Math.round(v)));
}

/**
 * Mutates features/availability with composite + interaction values.
 */
function applyCompositeScores(features, availability) {
  const f = features;
  const a = availability;

  const incomeQuality = clip100(
    (num(f.salary_regularity_score, 0) * 40 +
      (1 - Math.min(1, num(f.salary_cv, 0))) * 30 +
      num(f.salary_detected, 0) * 20 +
      (1 - Math.min(1, num(f.multi_employer_flag, 0) * 0.3)) * 10)
  );
  setMapped(f, a, 'income_quality_score', incomeQuality, 'derived');

  const repaymentHistory = clip100(
    num(f.emi_success_rate, 0.5) * 50 +
      (1 - Math.min(1, num(f.emi_bounce_rate, 0))) * 30 +
      (1 - Math.min(1, num(f.nach_return_rate, 0))) * 20
  );
  setMapped(f, a, 'repayment_history_score', repaymentHistory, 'derived');

  const spendingDiscipline = clip100(
    (1 - Math.min(1, num(f.spending_to_income_ratio, 0.5))) * 40 +
      (1 - Math.min(1, num(f.cash_txn_share, 0))) * 20 +
      num(f.financial_discipline_score, 50) * 0.4
  );
  setMapped(f, a, 'spending_discipline_score', spendingDiscipline, 'derived');

  const liquidity = clip100(
    Math.min(40, num(f.eod_balance_months_income_cover, 0) * 20) +
      (1 - Math.min(1, num(f.balance_cv, 0))) * 30 +
      (num(f.balance_trend_direction, 0) >= 0 ? 20 : 0) +
      (1 - Math.min(1, num(f.days_negative_balance, 0) / 30)) * 10
  );
  setMapped(f, a, 'liquidity_score', liquidity, 'derived');

  const debtBurden = clip100(
    100 -
      Math.min(60, num(f.foir, 0) * 100) -
      Math.min(20, num(f.payday_loan_lender_count, 0) * 5) -
      Math.min(20, num(f.existing_debt_load_ratio, 0) * 40)
  );
  setMapped(f, a, 'debt_burden_score', debtBurden, 'derived');

  const fraudRisk = clip100(
    Math.min(100,
      num(f.fraud_high_severity_count, 0) * 25 +
        num(f.fraud_medium_severity_count, 0) * 10 +
        num(f.total_fraud_severity_score, 0) * 2 +
        num(f.collection_flag, 0) * 40
    )
  );
  setMapped(f, a, 'fraud_risk_score', fraudRisk, 'derived');

  const circularRisk = clip100(
    Math.min(100,
      num(f.circular_risk_level, 0) * 30 +
        num(f.circular_txn_count, 0) * 5 +
        num(f.circular_high_risk_flag, 0) * 40
    )
  );
  setMapped(f, a, 'circular_transaction_risk_score', circularRisk, 'derived');

  const resilience = clip100(
    (incomeQuality || 0) * 0.25 +
      (liquidity || 0) * 0.25 +
      (debtBurden || 0) * 0.25 +
      (repaymentHistory || 0) * 0.25
  );
  setMapped(f, a, 'financial_resilience_score', resilience, 'derived');

  const compositeRisk = clip100(
    100 -
      ((incomeQuality || 50) * 0.2 +
        (repaymentHistory || 50) * 0.2 +
        (liquidity || 50) * 0.15 +
        (debtBurden || 50) * 0.2 +
        (100 - (fraudRisk || 0)) * 0.15 +
        (100 - (circularRisk || 0)) * 0.1)
  );
  setMapped(f, a, 'composite_risk_score', compositeRisk, 'derived');

  const overall = clip100(
    (incomeQuality || 50) * 0.2 +
      (repaymentHistory || 50) * 0.2 +
      (spendingDiscipline || 50) * 0.1 +
      (liquidity || 50) * 0.15 +
      (debtBurden || 50) * 0.15 +
      (resilience || 50) * 0.1 +
      (100 - (fraudRisk || 0)) * 0.05 +
      (100 - (circularRisk || 0)) * 0.05
  );
  setMapped(f, a, 'overall_creditworthiness_index', overall, 'derived');

  // Interactions
  setMapped(
    f,
    a,
    'payday_count_x_lender_count',
    num(f.payday_loan_count, 0) * num(f.payday_loan_lender_count, 0),
    'derived'
  );
  setMapped(
    f,
    a,
    'foir_x_discipline_score',
    num(f.foir, 0) * num(f.financial_discipline_score, 50),
    'derived'
  );
  setMapped(
    f,
    a,
    'emi_bounce_x_payday_flag',
    num(f.emi_bounce_rate, 0) * num(f.payday_loan_detected, 0),
    'derived'
  );
  setMapped(
    f,
    a,
    'balance_cv_x_payday_flag',
    num(f.balance_cv, 0) * num(f.payday_loan_detected, 0),
    'derived'
  );
  setMapped(f, a, 'salary_cv_x_foir', num(f.salary_cv, 0) * num(f.foir, 0), 'derived');
  setMapped(
    f,
    a,
    'circular_flag_x_payday_flag',
    num(f.circular_txn_detected, 0) * num(f.payday_loan_detected, 0),
    'derived'
  );
  setMapped(
    f,
    a,
    'collection_flag_x_discipline_score',
    num(f.collection_flag, 0) * num(f.financial_discipline_score, 50),
    'derived'
  );
  setMapped(
    f,
    a,
    'savings_x_emi_success',
    num(f.savings_rate, 0) * num(f.emi_success_rate, 0),
    'derived'
  );
  setMapped(
    f,
    a,
    'income_growth_x_balance_trend',
    num(f.month_credit_trend_slope, 0) * num(f.month_balance_trend_slope, 0),
    'derived'
  );
  setMapped(
    f,
    a,
    'payday_to_salary_x_lender_count',
    num(f.payday_loan_to_salary_ratio, 0) * num(f.payday_loan_lender_count, 0),
    'derived'
  );

  return { features: f, availability: a };
}

module.exports = {
  applyCompositeScores,
  clip01,
  clip100,
};
