/**
 * Extract up to 300 bank-statement features from Digitap / bank-analyser JSON.
 * Accepts shapes with summary, analytics, fraud_analysis, monthly_breakup
 * (or nested under report/model/details).
 *
 * Composite (276-285) and interaction (286-295) slots are left null here —
 * filled by compositeScores.js after transforms.
 */

const { BANK_FEATURE_NAMES, emptyFeatureVector } = require('./featureSchema');
const {
  num,
  flag01,
  safeDiv,
  mean,
  coeffVar,
  linearSlope,
  skewness,
  shannonEntropy,
  daysBetween,
  parseMaybe,
  ynFlag,
  setMapped,
} = require('./featureMath');

const COMPOSITE_AND_INTERACTION = new Set([
  'composite_risk_score',
  'income_quality_score',
  'repayment_history_score',
  'spending_discipline_score',
  'liquidity_score',
  'debt_burden_score',
  'financial_resilience_score',
  'fraud_risk_score',
  'circular_transaction_risk_score',
  'overall_creditworthiness_index',
  'payday_count_x_lender_count',
  'foir_x_discipline_score',
  'emi_bounce_x_payday_flag',
  'balance_cv_x_payday_flag',
  'salary_cv_x_foir',
  'circular_flag_x_payday_flag',
  'collection_flag_x_discipline_score',
  'savings_x_emi_success',
  'income_growth_x_balance_trend',
  'payday_to_salary_x_lender_count',
]);

function unwrapBankPayload(raw) {
  const parsed = parseMaybe(raw) || {};
  const root =
    parsed.report ||
    parsed.model ||
    parsed.details ||
    parsed.data ||
    parsed.analysis_report ||
    parsed;
  return {
    summary: root.summary || root.Summary || {},
    analytics: root.analytics || root.Analytics || {},
    fraud: root.fraud_analysis || root.fraudAnalysis || root.fraud || {},
    monthly: Array.isArray(root.monthly_breakup)
      ? root.monthly_breakup
      : Array.isArray(root.monthlyBreakup)
        ? root.monthlyBreakup
        : Array.isArray(root.months)
          ? root.months
          : [],
    root,
  };
}

function cat(summary, key) {
  return summary[key] || summary[key?.toUpperCase?.()] || {};
}

function bandCode(band) {
  const s = String(band || '').toUpperCase().replace(/\s+/g, '_');
  const map = {
    VERY_LOW_RISK: 5,
    LOW_RISK: 4,
    MEDIUM_RISK: 3,
    HIGH_RISK: 2,
    VERY_HIGH_RISK: 1,
    NEGLIGIBLE: 5,
    LOW: 4,
    MEDIUM: 3,
    HIGH: 2,
    VERY_HIGH: 1,
  };
  return map[s] ?? null;
}

function circularRiskLevel(level) {
  const s = String(level || '').toUpperCase();
  if (s === 'LOW' || s === '1') return 1;
  if (s === 'MEDIUM' || s === '2') return 2;
  if (s === 'HIGH' || s === '3') return 3;
  return null;
}

function monthField(m, ...keys) {
  for (const k of keys) {
    if (m[k] != null && m[k] !== '') return num(m[k], null);
  }
  return null;
}

/**
 * @param {object|string|null} rawBankJson
 * @param {{ lookbackMonths?: number, thinAaReport?: object|null }} [opts]
 * @returns {{ features: object, availability: object, aaReportSubset: object|null, sourceShape: string }}
 */
function extractBankFeatures(rawBankJson, opts = {}) {
  const { features, availability } = emptyFeatureVector();
  // Keep only bank names in this extractor's working set
  for (const name of Object.keys(features)) {
    if (!BANK_FEATURE_NAMES.includes(name)) {
      delete features[name];
      delete availability[name];
    }
  }
  for (const name of BANK_FEATURE_NAMES) {
    features[name] = null;
    availability[name] = 'unavailable';
  }

  const lookback = opts.lookbackMonths ?? 6;
  const { summary, analytics, fraud, monthly, root } = unwrapBankPayload(rawBankJson);
  const thin = opts.thinAaReport || null;

  const hasRich =
    Object.keys(summary).length > 0 ||
    Object.keys(analytics).length > 0 ||
    monthly.length > 0 ||
    Object.keys(fraud).length > 0;

  if (!hasRich && !thin) {
    return {
      features,
      availability,
      aaReportSubset: null,
      sourceShape: 'empty',
    };
  }

  const salary = cat(summary, 'salary');
  const payday = cat(summary, 'payday_loans');
  const loanRepay = cat(summary, 'loan_repayments');
  const cashWd = cat(summary, 'cash_withdrawal');
  const circular = cat(summary, 'circular_transactions');
  const selfXfer = cat(summary, 'self_transfer');
  const inwardBounce = cat(summary, 'inward_bounce');
  const cashDep = cat(summary, 'cash_deposit');
  const investment = cat(summary, 'investment');
  const customerPay = cat(summary, 'customer_payments');
  const loansAdv = cat(summary, 'loan_and_advances');
  const bankCharges = cat(summary, 'bank_charges');
  const taxRefund = cat(summary, 'tax_refund');
  const chequeDep = cat(summary, 'cheque_deposit');

  const dsc = analytics.debt_service_capacity || {};
  const fd = analytics.financial_discipline || {};
  const rcr = analytics.recurring_commitment_reliability || {};
  const pts = analytics.propensity_to_save || {};
  const dscRaw = dsc.raw_metrics || {};
  const dscInputs = dsc.inputs_used || {};
  const fdRaw = fd.raw_metrics || {};
  const rcrRaw = rcr.raw_metrics || {};
  const rcrSub = rcr.sub_scores || {};
  const ptsRaw = pts.raw_metrics || {};

  const statementMonths = Math.max(
    lookback,
    monthly.length || 0,
    num(root.statement_months, 0) || 0
  );
  setMapped(features, availability, 'statement_months', statementMonths || lookback, 'derived');

  // --- Income & Salary ---
  const salaryDetected = Boolean(salary.detected) || num(salary.count, 0) > 0;
  setMapped(features, availability, 'salary_detected', flag01(salaryDetected), 'mapped');
  setMapped(features, availability, 'salary_count', num(salary.count, salaryDetected ? null : 0), 'mapped');
  setMapped(features, availability, 'salary_total_amount', num(salary.total_amount), 'mapped');
  setMapped(features, availability, 'salary_avg_amount', num(salary.average_amount), 'mapped');

  const salaryTx = Array.isArray(salary.transactions) ? salary.transactions : [];
  const salaryAmounts = salaryTx.map((t) => num(t.amount, null)).filter((n) => n != null);
  if (!salaryAmounts.length && num(salary.average_amount) != null) {
    salaryAmounts.push(num(salary.average_amount));
  }
  setMapped(features, availability, 'salary_cv', salaryAmounts.length ? coeffVar(salaryAmounts) : 0, 'derived');
  setMapped(
    features,
    availability,
    'salary_months_covered',
    num(salary.months_covered, salaryAmounts.length ? Math.min(statementMonths, num(salary.count, 0)) : 0),
    'derived'
  );
  setMapped(
    features,
    availability,
    'salary_regularity_score',
    safeDiv(num(salary.count, 0), statementMonths || lookback, 0),
    'derived'
  );
  const salarySpan = daysBetween(
    salary.date_range?.start || salary.first_date,
    salary.date_range?.end || salary.last_date
  );
  setMapped(features, availability, 'salary_first_to_last_days', salarySpan, 'derived');
  const sMin = salaryAmounts.length ? Math.min(...salaryAmounts) : num(salary.min_amount);
  const sMax = salaryAmounts.length ? Math.max(...salaryAmounts) : num(salary.max_amount);
  setMapped(features, availability, 'salary_min_amount', sMin, 'derived');
  setMapped(features, availability, 'salary_max_amount', sMax, 'derived');
  setMapped(features, availability, 'salary_min_max_ratio', safeDiv(sMin, sMax, 0), 'derived');
  const confs = salaryTx.map((t) => num(t.confidence, null)).filter((n) => n != null);
  setMapped(features, availability, 'salary_confidence_avg', mean(confs), 'derived');
  const vendors = salary.vendors || salary.employers || [];
  const vendorCount = Array.isArray(vendors) ? vendors.length : num(salary.vendor_count, 0);
  setMapped(features, availability, 'salary_vendor_count', vendorCount, 'mapped');
  setMapped(features, availability, 'multi_employer_flag', flag01(vendorCount > 1), 'derived');

  const monthlyIncome =
    num(ptsRaw.monthly_income) ??
    num(salary.average_amount) ??
    num(thin?.estimated_monthly_income);
  setMapped(features, availability, 'monthly_income_avg', monthlyIncome, 'mapped');

  // --- Payday ---
  const paydayDetected = Boolean(payday.detected) || num(payday.count, 0) > 0;
  setMapped(features, availability, 'payday_loan_detected', flag01(paydayDetected), 'mapped');
  setMapped(features, availability, 'payday_loan_count', num(payday.count, 0), 'mapped');
  setMapped(features, availability, 'payday_loan_total_amount', num(payday.total_amount, 0), 'mapped');
  const paydayLenders = payday.lenders || [];
  const paydayLenderCount = Array.isArray(paydayLenders)
    ? paydayLenders.length
    : num(payday.lender_count, 0);
  setMapped(features, availability, 'payday_loan_lender_count', paydayLenderCount, 'mapped');
  setMapped(
    features,
    availability,
    'payday_loan_avg_amount',
    num(payday.average_amount, safeDiv(num(payday.total_amount, 0), num(payday.count, 0), 0)),
    'derived'
  );
  setMapped(
    features,
    availability,
    'payday_loan_to_salary_ratio',
    safeDiv(num(payday.total_amount, 0), num(salary.total_amount, 0), 0),
    'derived'
  );
  setMapped(
    features,
    availability,
    'payday_loan_monthly_frequency',
    safeDiv(num(payday.count, 0), statementMonths || lookback, 0),
    'derived'
  );
  const paydayRecency = daysBetween(
    payday.last_date || payday.date_range?.end,
    root.statement_end_date || root.end_date || new Date().toISOString().slice(0, 10)
  );
  setMapped(features, availability, 'payday_loan_recency_days', paydayRecency, 'derived');
  setMapped(features, availability, 'days_since_latest_payday', paydayRecency, 'derived');
  const paydayTx = Array.isArray(payday.transactions) ? payday.transactions : [];
  const paydayAmts = paydayTx.map((t) => num(t.amount, null)).filter((n) => n != null);
  setMapped(
    features,
    availability,
    'payday_loan_max_single',
    paydayAmts.length ? Math.max(...paydayAmts) : num(payday.max_amount),
    'derived'
  );
  setMapped(
    features,
    availability,
    'payday_loans_per_month_3m',
    num(payday.count_last_3m, safeDiv(num(payday.count, 0), 3, 0)),
    'derived'
  );

  // --- Loan repayments ---
  setMapped(features, availability, 'loan_repayment_count', num(loanRepay.count, 0), 'mapped');
  setMapped(features, availability, 'loan_repayment_total', num(loanRepay.total_amount, 0), 'mapped');
  setMapped(features, availability, 'loan_repayment_avg', num(loanRepay.average_amount, 0), 'mapped');
  const lrLenders = loanRepay.lenders || [];
  setMapped(
    features,
    availability,
    'loan_repayment_lender_count',
    Array.isArray(lrLenders) ? lrLenders.length : num(loanRepay.lender_count, 0),
    'mapped'
  );
  const totalIncomeProxy =
    monthlyIncome != null ? monthlyIncome * (statementMonths || lookback) : num(salary.total_amount, 0);
  setMapped(
    features,
    availability,
    'loan_repayment_to_income_ratio',
    safeDiv(num(loanRepay.total_amount, 0), totalIncomeProxy, 0),
    'derived'
  );
  const repayTx = Array.isArray(loanRepay.transactions) ? loanRepay.transactions : [];
  const majorCount = repayTx.filter((t) => /MAJOR/i.test(String(t.lender_type || ''))).length;
  const nbfcCount = repayTx.filter((t) => /NBFC/i.test(String(t.lender_type || ''))).length;
  const paydayRepay = repayTx.filter((t) => /PAYDAY/i.test(String(t.lender_type || ''))).length;
  setMapped(features, availability, 'major_lender_repayment_count', majorCount, 'derived');
  setMapped(features, availability, 'nbfc_repayment_count', nbfcCount, 'derived');
  setMapped(features, availability, 'payday_repayment_count', paydayRepay, 'derived');
  setMapped(
    features,
    availability,
    'loan_repayment_monthly_avg',
    safeDiv(num(loanRepay.total_amount, 0), statementMonths || lookback, 0),
    'derived'
  );

  // --- EMI & obligations ---
  const totalEmi = num(rcrRaw.total_emi ?? dscRaw.total_emi, 0);
  const totalEmiBounce = num(rcrRaw.total_emi_bounce ?? dscRaw.total_emi_bounce, 0);
  setMapped(features, availability, 'total_emi_count', totalEmi, 'mapped');
  setMapped(features, availability, 'total_emi_bounce_count', totalEmiBounce, 'mapped');
  setMapped(features, availability, 'emi_bounce_rate', safeDiv(totalEmiBounce, totalEmi, 0), 'derived');
  setMapped(
    features,
    availability,
    'total_fixed_obligations',
    num(dscRaw.total_fixed_obligations ?? rcrRaw.total_fixed_obligations, 0),
    'mapped'
  );
  setMapped(
    features,
    availability,
    'monthly_emi_obligation',
    num(dscInputs.monthly_emi ?? dscRaw.monthly_emi, 0),
    'mapped'
  );
  setMapped(
    features,
    availability,
    'total_penalty_charges',
    num(dscRaw.total_penalty_charges ?? fdRaw.total_penalty_charges, 0),
    'mapped'
  );
  setMapped(features, availability, 'total_ecs_nach_count', num(rcrRaw.total_ecs_nach, 0), 'mapped');
  setMapped(
    features,
    availability,
    'recurring_obligations_detected',
    flag01(num(rcrRaw.recurring_obligations_detected, 0) >= 1 || totalEmi > 0),
    'derived'
  );
  setMapped(
    features,
    availability,
    'emi_success_rate',
    num(rcrSub.emi_success_rate, 1 - safeDiv(totalEmiBounce, totalEmi, 0)),
    'derived'
  );
  setMapped(features, availability, 'nach_return_rate', num(rcrSub.nach_return_rate, 0), 'mapped');
  setMapped(features, availability, 'obligation_hit_rate', num(rcrSub.obligation_hit_rate, null), 'mapped');
  setMapped(
    features,
    availability,
    'monthly_consistency_score',
    num(rcrSub.monthly_consistency_score ?? rcr.score, null),
    'mapped'
  );
  setMapped(features, availability, 'obligation_cv', num(rcrRaw.obligation_cv, 0), 'mapped');

  // --- Monthly series ---
  const credits = monthly.map((m) => monthField(m, 'total_credits', 'credits', 'credit_amount'));
  const debits = monthly.map((m) => monthField(m, 'total_debits', 'debits', 'debit_amount'));
  const balances = monthly.map((m) => monthField(m, 'avg_balance', 'eod_balance', 'balance'));
  const nets = monthly.map((m, i) => {
    const n = monthField(m, 'net_cash_flow', 'net');
    if (n != null) return n;
    if (credits[i] != null && debits[i] != null) return credits[i] - debits[i];
    return null;
  });
  const creditVals = credits.filter((n) => n != null);
  const debitVals = debits.filter((n) => n != null);
  const balVals = balances.filter((n) => n != null);
  const netVals = nets.filter((n) => n != null);

  setMapped(features, availability, 'total_credits', creditVals.reduce((s, v) => s + v, 0), 'derived');
  setMapped(features, availability, 'total_debits', debitVals.reduce((s, v) => s + v, 0), 'derived');
  setMapped(
    features,
    availability,
    'net_cash_flow_total',
    features.total_credits - features.total_debits,
    'derived'
  );
  setMapped(features, availability, 'avg_monthly_credits', mean(creditVals), 'derived');
  setMapped(features, availability, 'avg_monthly_debits', mean(debitVals), 'derived');
  setMapped(features, availability, 'avg_monthly_credits_6m', mean(creditVals.slice(-6)), 'derived');
  setMapped(features, availability, 'avg_monthly_debits_6m', mean(debitVals.slice(-6)), 'derived');
  setMapped(features, availability, 'avg_monthly_credits_12m', mean(creditVals.slice(-12)), 'derived');
  setMapped(
    features,
    availability,
    'credit_debit_ratio',
    safeDiv(features.total_credits, features.total_debits, 0),
    'derived'
  );
  setMapped(
    features,
    availability,
    'credit_count',
    num(root.credit_count ?? summary.credit_count, creditVals.length),
    'mapped'
  );
  setMapped(
    features,
    availability,
    'debit_count',
    num(root.debit_count ?? summary.debit_count, debitVals.length),
    'mapped'
  );
  setMapped(features, availability, 'net_cash_flow_3m', mean(netVals.slice(-3)), 'derived');
  setMapped(features, availability, 'net_cash_flow_6m', mean(netVals.slice(-6)), 'derived');
  setMapped(features, availability, 'cashflow_volatility_cv', coeffVar(netVals), 'derived');
  setMapped(
    features,
    availability,
    'months_positive_cashflow',
    netVals.filter((n) => n > 0).length,
    'derived'
  );
  setMapped(
    features,
    availability,
    'months_negative_cashflow',
    netVals.filter((n) => n < 0).length,
    'derived'
  );

  // Balance analytics
  const avgBal =
    mean(balVals) ??
    num(thin?.avg_balance) ??
    num(root.avg_balance ?? summary.avg_balance ?? summary.average_balance);
  setMapped(features, availability, 'avg_eod_balance', avgBal, 'mapped');
  setMapped(features, availability, 'avg_balance_3m', mean(balVals.slice(-3)), 'derived');
  setMapped(features, availability, 'avg_balance_6m', mean(balVals.slice(-6)) ?? avgBal, 'derived');
  setMapped(features, availability, 'avg_balance_12m', mean(balVals.slice(-12)) ?? avgBal, 'derived');
  setMapped(
    features,
    availability,
    'min_balance_3m',
    balVals.slice(-3).length ? Math.min(...balVals.slice(-3)) : null,
    'derived'
  );
  setMapped(
    features,
    availability,
    'min_balance_6m',
    balVals.slice(-6).length ? Math.min(...balVals.slice(-6)) : null,
    'derived'
  );
  setMapped(
    features,
    availability,
    'max_balance_3m',
    balVals.slice(-3).length ? Math.max(...balVals.slice(-3)) : null,
    'derived'
  );
  setMapped(
    features,
    availability,
    'max_balance_12m',
    balVals.length ? Math.max(...balVals) : null,
    'derived'
  );
  setMapped(features, availability, 'balance_cv', coeffVar(balVals), 'derived');

  const negDays =
    num(thin?.negative_balance_days) ??
    num(root.negative_balance_days ?? summary.negative_balance_days ?? fdRaw.negative_balance_days, 0);
  setMapped(features, availability, 'days_negative_balance', negDays, 'mapped');
  setMapped(features, availability, 'negative_balance_flag', flag01(negDays > 0), 'derived');
  setMapped(
    features,
    availability,
    'min_to_avg_balance_ratio',
    safeDiv(features.min_balance_6m, avgBal, 0),
    'derived'
  );
  const balSlope = linearSlope(balVals);
  setMapped(features, availability, 'balance_trend_slope_pct', balSlope, 'derived');
  setMapped(
    features,
    availability,
    'balance_trend_direction',
    balSlope > 0 ? 1 : balSlope < 0 ? -1 : 0,
    'derived'
  );

  // Day-of-month balance proxies (often absent)
  ['avg_balance_day1', 'avg_balance_day5', 'avg_balance_day10', 'avg_balance_day15', 'avg_balance_day30'].forEach(
    (k) => setMapped(features, availability, k, num(summary[k] ?? root[k]), 'mapped')
  );
  setMapped(
    features,
    availability,
    'balance_day1_to_day30_drop',
    features.avg_balance_day1 != null && features.avg_balance_day30 != null
      ? features.avg_balance_day1 - features.avg_balance_day30
      : null,
    'derived'
  );
  setMapped(
    features,
    availability,
    'eod_balance_months_income_cover',
    safeDiv(avgBal, monthlyIncome, 0),
    'derived'
  );

  // Savings / DSC / discipline
  setMapped(features, availability, 'propensity_to_save_score', num(pts.score), 'mapped');
  setMapped(features, availability, 'savings_rate', num(ptsRaw.savings_rate ?? pts.rate), 'mapped');
  setMapped(
    features,
    availability,
    'monthly_investment_amount',
    num(ptsRaw.monthly_investment ?? investment.average_amount),
    'mapped'
  );
  setMapped(
    features,
    availability,
    'dedicated_instruments_count',
    num(ptsRaw.dedicated_instruments_count, Array.isArray(investment.vendors) ? investment.vendors.length : 0),
    'mapped'
  );
  setMapped(features, availability, 'savings_regularity_rate', num(ptsRaw.savings_regularity_rate), 'mapped');
  setMapped(features, availability, 'months_with_savings', num(ptsRaw.months_with_savings, 0), 'mapped');
  setMapped(
    features,
    availability,
    'balance_buffer_months_income',
    safeDiv(avgBal, monthlyIncome, 0),
    'derived'
  );
  setMapped(
    features,
    availability,
    'emergency_fund_months_covered',
    safeDiv(avgBal, features.avg_monthly_debits, 0),
    'derived'
  );
  setMapped(features, availability, 'total_investment_outflows', num(investment.total_amount, 0), 'mapped');

  setMapped(features, availability, 'debt_service_capacity_score', num(dsc.score), 'mapped');
  setMapped(features, availability, 'debt_service_band_code', bandCode(dsc.band || dsc.risk_band), 'mapped');
  const monthlyEmi = features.monthly_emi_obligation || 0;
  const foir =
    num(dscRaw.foir ?? dscInputs.foir) ??
    (monthlyIncome > 0 ? safeDiv(monthlyEmi, monthlyIncome, null) : null);
  setMapped(features, availability, 'foir', foir, foir != null ? 'derived' : 'unavailable');
  setMapped(features, availability, 'total_payday_debt', num(payday.total_amount, 0), 'derived');
  setMapped(features, availability, 'total_loan_disbursal', num(loansAdv.total_amount, 0), 'mapped');
  setMapped(
    features,
    availability,
    'existing_debt_load_ratio',
    safeDiv(monthlyEmi, monthlyIncome, 0),
    'derived'
  );
  setMapped(
    features,
    availability,
    'total_debt_amount',
    num(dscRaw.total_debt_amount, num(payday.total_amount, 0) + num(loansAdv.total_amount, 0)),
    'derived'
  );
  setMapped(features, availability, 'months_of_cover_eod', safeDiv(avgBal, monthlyEmi || monthlyIncome, 0), 'derived');
  setMapped(
    features,
    availability,
    'negative_balance_penalty_score',
    num(dscRaw.negative_balance_penalty_score, negDays > 0 ? Math.min(1, negDays / 30) : 0),
    'derived'
  );
  setMapped(features, availability, 'monthly_utilities', num(dscInputs.monthly_utilities), 'mapped');
  setMapped(
    features,
    availability,
    'debt_service_capacity_sub_score_1',
    num(dsc.sub_scores?.primary ?? dsc.sub_scores?.score_1),
    'mapped'
  );

  setMapped(features, availability, 'financial_discipline_score', num(fd.score), 'mapped');
  setMapped(
    features,
    availability,
    'financial_discipline_band_code',
    bandCode(fd.band || fd.risk_band),
    'mapped'
  );
  setMapped(
    features,
    availability,
    'hard_override_applied_flag',
    flag01(Boolean(fd.hard_override_applied || fdRaw.hard_override_applied)),
    'mapped'
  );
  const bounceCount =
    num(thin?.bounce_count) ??
    num(fdRaw.total_bounces ?? inwardBounce.count ?? root.bounce_count, 0);
  setMapped(features, availability, 'total_bounces', bounceCount, 'mapped');
  setMapped(
    features,
    availability,
    'bounce_frequency_per_month',
    safeDiv(bounceCount, statementMonths || lookback, 0),
    'derived'
  );
  setMapped(
    features,
    availability,
    'penalty_burden_ratio',
    safeDiv(features.total_penalty_charges, monthlyIncome || 1, 0),
    'derived'
  );
  setMapped(features, availability, 'total_penalty_amount', features.total_penalty_charges, 'derived');
  setMapped(
    features,
    availability,
    'negative_balance_day_pct',
    safeDiv(negDays, (statementMonths || lookback) * 30, 0),
    'derived'
  );
  setMapped(
    features,
    availability,
    'returned_mandates_per_month',
    num(fdRaw.returned_mandates_per_month, safeDiv(num(rcrRaw.mandate_return_count, 0), statementMonths, 0)),
    'derived'
  );
  setMapped(features, availability, 'reversal_pct', num(fdRaw.reversal_pct, 0), 'mapped');
  setMapped(
    features,
    availability,
    'min_balance_violations_per_month',
    num(fdRaw.min_balance_violations_per_month, 0),
    'mapped'
  );
  setMapped(features, availability, 'balance_volatility_cv', features.balance_cv, 'derived');

  setMapped(features, availability, 'recurring_commitment_score', num(rcr.score), 'mapped');
  setMapped(features, availability, 'recurring_band_code', bandCode(rcr.band || rcr.risk_band), 'mapped');
  setMapped(
    features,
    availability,
    'emi_bounce_severity_score',
    num(rcrSub.emi_bounce_severity_score, features.emi_bounce_rate),
    'derived'
  );
  setMapped(
    features,
    availability,
    'weighted_bounces_per_month',
    num(rcrRaw.weighted_bounces_per_month, features.bounce_frequency_per_month),
    'derived'
  );
  setMapped(features, availability, 'penalty_ratio_score', num(rcrSub.penalty_ratio_score), 'mapped');
  setMapped(features, availability, 'nach_reliability_score', num(rcrSub.nach_reliability_score), 'mapped');
  setMapped(features, availability, 'nach_total_mandates', num(rcrRaw.nach_total_mandates ?? rcrRaw.total_ecs_nach, 0), 'mapped');
  setMapped(features, availability, 'mandate_return_count', num(rcrRaw.mandate_return_count, 0), 'mapped');

  // Cash / circular / fraud
  setMapped(features, availability, 'cash_withdrawal_detected', flag01(Boolean(cashWd.detected) || num(cashWd.count, 0) > 0), 'mapped');
  setMapped(features, availability, 'cash_withdrawal_count', num(cashWd.count, 0), 'mapped');
  setMapped(features, availability, 'cash_withdrawal_total', num(cashWd.total_amount, 0), 'mapped');
  setMapped(features, availability, 'cash_withdrawal_avg', num(cashWd.average_amount, 0), 'mapped');
  setMapped(
    features,
    availability,
    'cash_withdrawal_to_income_ratio',
    safeDiv(num(cashWd.total_amount, 0), totalIncomeProxy, 0),
    'derived'
  );
  setMapped(
    features,
    availability,
    'cash_withdrawal_monthly_freq',
    safeDiv(num(cashWd.count, 0), statementMonths || lookback, 0),
    'derived'
  );
  setMapped(features, availability, 'atm_own_bank_count', num(cashWd.own_bank_count ?? cashWd.atm_own_bank_count, 0), 'mapped');
  setMapped(features, availability, 'atm_other_bank_count', num(cashWd.other_bank_count ?? cashWd.atm_other_bank_count, 0), 'mapped');

  const circDetected = Boolean(circular.detected) || num(circular.count, 0) > 0;
  setMapped(features, availability, 'circular_txn_detected', flag01(circDetected), 'mapped');
  setMapped(features, availability, 'circular_txn_count', num(circular.count, 0), 'mapped');
  setMapped(features, availability, 'circular_txn_total_amount', num(circular.total_amount, 0), 'mapped');
  setMapped(features, availability, 'circular_clusters', num(circular.clusters, 0), 'mapped');
  setMapped(features, availability, 'circular_outflow_ratio', num(circular.outflow_ratio, 0), 'mapped');
  setMapped(features, availability, 'circular_structuring_patterns', num(circular.structuring_patterns, 0), 'mapped');
  setMapped(features, availability, 'circular_flip_pairs', num(circular.flip_pairs, 0), 'mapped');
  setMapped(features, availability, 'circular_net_retained', num(circular.net_retained, 0), 'mapped');
  setMapped(
    features,
    availability,
    'circular_risk_level',
    circularRiskLevel(circular.risk_level || circular.risk),
    'mapped'
  );
  setMapped(features, availability, 'circular_trigger_credit_total', num(circular.trigger_credit_total, 0), 'mapped');

  const fraudIndicators = fraud.indicators || fraud.flags || {};
  const fraudList = Array.isArray(fraudIndicators)
    ? fraudIndicators
    : Object.entries(fraudIndicators).map(([k, v]) => ({ name: k, ...(typeof v === 'object' ? v : { flag: v }) }));
  const fraudFlagged = fraudList.filter((f) => ynFlag(f.flag ?? f.value ?? f.detected) === 1);
  const sevHigh = fraudFlagged.filter((f) => /high/i.test(String(f.severity || ''))).length;
  const sevMed = fraudFlagged.filter((f) => /medium/i.test(String(f.severity || ''))).length;
  const sevLow = fraudFlagged.filter((f) => /low/i.test(String(f.severity || ''))).length;
  setMapped(features, availability, 'fraud_total_indicators', num(fraud.total_indicators, fraudList.length), 'mapped');
  setMapped(features, availability, 'fraud_total_flagged', num(fraud.total_flagged, fraudFlagged.length), 'mapped');
  setMapped(
    features,
    availability,
    'fraud_high_severity_count',
    num(fraud.high_severity_count, sevHigh) ||
      (Array.isArray(thin?.flagged_categories_found)
        ? thin.flagged_categories_found.filter((c) =>
            /gambling|betting|crypto|mule|layering|fraud/i.test(String(c))
          ).length
        : 0),
    'derived'
  );
  setMapped(features, availability, 'fraud_medium_severity_count', num(fraud.medium_severity_count, sevMed), 'derived');
  setMapped(features, availability, 'fraud_low_severity_count', num(fraud.low_severity_count, sevLow), 'derived');

  const pickFraud = (...keys) => {
    for (const k of keys) {
      const hit = fraudList.find((f) => String(f.name || f.code || '').toLowerCase() === k.toLowerCase());
      if (hit) return ynFlag(hit.flag ?? hit.value ?? hit.detected);
      if (fraud[k] != null) return ynFlag(fraud[k]);
    }
    return 0;
  };
  setMapped(features, availability, 'irregular_interest_charges_flag', pickFraud('irregular_interest_charges'), 'mapped');
  setMapped(features, availability, 'irregular_salary_credits_flag', pickFraud('irregular_salary_credits'), 'mapped');
  setMapped(features, availability, 'negative_eod_balance_flag', pickFraud('negative_eod_balance') || flag01(negDays > 0), 'derived');
  setMapped(features, availability, 'equal_credit_debit_flag', pickFraud('equal_credit_debit'), 'mapped');
  setMapped(features, availability, 'suspicious_rtgs_flag', pickFraud('suspicious_rtgs'), 'mapped');
  setMapped(features, availability, 'salary_timing_irregular_flag', pickFraud('salary_timing_irregular'), 'mapped');
  setMapped(features, availability, 'salary_amount_variance_flag', pickFraud('salary_amount_variance'), 'mapped');
  setMapped(
    features,
    availability,
    'total_fraud_severity_score',
    num(
      fraud.total_severity_score,
      features.fraud_high_severity_count * 3 +
        features.fraud_medium_severity_count * 2 +
        features.fraud_low_severity_count
    ),
    'derived'
  );

  // Customer payments / loans & advances / spending
  setMapped(features, availability, 'customer_payment_count', num(customerPay.count, 0), 'mapped');
  setMapped(features, availability, 'customer_payment_total', num(customerPay.total_amount, 0), 'mapped');
  setMapped(features, availability, 'customer_payment_avg', num(customerPay.average_amount, 0), 'mapped');
  setMapped(
    features,
    availability,
    'customer_payment_monthly_freq',
    safeDiv(num(customerPay.count, 0), statementMonths || lookback, 0),
    'derived'
  );
  setMapped(
    features,
    availability,
    'customer_payment_to_income_ratio',
    safeDiv(num(customerPay.total_amount, 0), totalIncomeProxy, 0),
    'derived'
  );
  setMapped(features, availability, 'loan_advance_detected', flag01(Boolean(loansAdv.detected) || num(loansAdv.count, 0) > 0), 'mapped');
  setMapped(features, availability, 'loan_advance_count', num(loansAdv.count, 0), 'mapped');
  setMapped(features, availability, 'loan_advance_total', num(loansAdv.total_amount, 0), 'mapped');
  setMapped(features, availability, 'loan_advance_avg', num(loansAdv.average_amount, 0), 'mapped');

  setMapped(features, availability, 'total_spending', features.total_debits, 'derived');
  setMapped(features, availability, 'monthly_avg_spending', features.avg_monthly_debits, 'derived');
  setMapped(
    features,
    availability,
    'spending_to_income_ratio',
    safeDiv(features.avg_monthly_debits, monthlyIncome, 0),
    'derived'
  );
  const days = Math.max(1, (statementMonths || lookback) * 30);
  setMapped(
    features,
    availability,
    'debit_txn_per_day',
    safeDiv(features.debit_count, days, 0),
    'derived'
  );
  setMapped(
    features,
    availability,
    'avg_debit_amount',
    safeDiv(features.total_debits, features.debit_count, 0),
    'derived'
  );
  setMapped(features, availability, 'upi_debit_count', num(summary.upi_debit_count ?? root.upi_debit_count, 0), 'mapped');
  setMapped(features, availability, 'pos_debit_count', num(summary.pos_debit_count ?? root.pos_debit_count, 0), 'mapped');
  setMapped(features, availability, 'high_value_debit_count', num(summary.high_value_debit_count, 0), 'mapped');
  setMapped(features, availability, 'discretionary_spend_share', num(summary.discretionary_spend_share), 'mapped');
  setMapped(features, availability, 'intl_txn_count', num(summary.intl_txn_count, 0), 'mapped');

  // Monthly trends
  setMapped(features, availability, 'month_credit_trend_slope', linearSlope(creditVals), 'derived');
  setMapped(features, availability, 'month_debit_trend_slope', linearSlope(debitVals), 'derived');
  setMapped(features, availability, 'month_balance_trend_slope', balSlope, 'derived');
  setMapped(
    features,
    availability,
    'max_single_month_credits',
    creditVals.length ? Math.max(...creditVals) : null,
    'derived'
  );
  setMapped(
    features,
    availability,
    'min_single_month_credits',
    creditVals.length ? Math.min(...creditVals) : null,
    'derived'
  );
  const creditCounts = monthly.map((m) => monthField(m, 'credit_count', 'credits_count'));
  setMapped(
    features,
    availability,
    'credit_count_trend_slope',
    linearSlope(creditCounts.filter((n) => n != null)),
    'derived'
  );
  const zeroActivity = monthly.filter((m) => {
    const c = monthField(m, 'total_credits', 'credits') || 0;
    const d = monthField(m, 'total_debits', 'debits') || 0;
    return c === 0 && d === 0;
  }).length;
  setMapped(features, availability, 'zero_activity_months_count', zeroActivity, 'derived');
  setMapped(
    features,
    availability,
    'statement_months_active',
    Math.max(0, (monthly.length || statementMonths) - zeroActivity),
    'derived'
  );
  const last3c = mean(creditVals.slice(-3));
  const prev3c = mean(creditVals.slice(-6, -3));
  setMapped(features, availability, 'last_3m_vs_prev_3m_credit_ratio', safeDiv(last3c, prev3c, 0), 'derived');
  const last3b = mean(balVals.slice(-3));
  const prev3b = mean(balVals.slice(-6, -3));
  setMapped(features, availability, 'last_3m_vs_prev_3m_balance_ratio', safeDiv(last3b, prev3b, 0), 'derived');

  // Self transfers / bounces / deposits / investment / charges
  setMapped(features, availability, 'self_transfer_detected', flag01(Boolean(selfXfer.detected) || num(selfXfer.count, 0) > 0), 'mapped');
  setMapped(features, availability, 'self_transfer_count', num(selfXfer.count, 0), 'mapped');
  setMapped(features, availability, 'self_transfer_total', num(selfXfer.total_amount, 0), 'mapped');
  setMapped(features, availability, 'credit_reversal_detected', flag01(num(summary.credit_reversal_count, 0) > 0), 'mapped');
  setMapped(features, availability, 'credit_reversal_count', num(summary.credit_reversal_count, 0), 'mapped');
  setMapped(
    features,
    availability,
    'inward_bounce_detected',
    flag01(Boolean(inwardBounce.detected) || bounceCount > 0),
    'mapped'
  );
  setMapped(features, availability, 'inward_bounce_count', bounceCount, 'mapped');
  setMapped(features, availability, 'inward_bounce_total', num(inwardBounce.total_amount, 0), 'mapped');
  setMapped(features, availability, 'cash_deposit_detected', flag01(Boolean(cashDep.detected) || num(cashDep.count, 0) > 0), 'mapped');
  setMapped(features, availability, 'cash_deposit_count', num(cashDep.count, 0), 'mapped');
  setMapped(features, availability, 'cash_deposit_total', num(cashDep.total_amount, 0), 'mapped');
  setMapped(features, availability, 'cheque_deposit_detected', flag01(Boolean(chequeDep.detected) || num(chequeDep.count, 0) > 0), 'mapped');
  setMapped(features, availability, 'investment_income_detected', flag01(Boolean(investment.detected) || num(investment.count, 0) > 0), 'mapped');
  setMapped(features, availability, 'investment_count', num(investment.count, 0), 'mapped');
  setMapped(features, availability, 'investment_total', num(investment.total_amount, 0), 'mapped');
  setMapped(features, availability, 'tax_refund_detected', flag01(Boolean(taxRefund.detected) || num(taxRefund.count, 0) > 0), 'mapped');
  setMapped(features, availability, 'bank_charges_total', num(bankCharges.total_amount, 0), 'mapped');
  setMapped(features, availability, 'amb_charges_count', num(bankCharges.amb_count ?? bankCharges.count, 0), 'mapped');
  setMapped(features, availability, 'bank_charges_months', num(bankCharges.months, 0), 'mapped');
  const collectionFlag =
    flag01(
      Boolean(bankCharges.collection_recovery) ||
        (Array.isArray(thin?.flagged_categories_found) &&
          thin.flagged_categories_found.some((c) => /collection/i.test(String(c))))
    );
  setMapped(features, availability, 'collection_recovery_flag', collectionFlag, 'mapped');
  setMapped(features, availability, 'gst_charges_on_bank_fees', num(bankCharges.gst_amount, 0), 'mapped');

  // Lender diversity / channel / counterparty / temporal
  const distinctLenders = new Set([
    ...(Array.isArray(paydayLenders) ? paydayLenders.map(String) : []),
    ...(Array.isArray(lrLenders) ? lrLenders.map((l) => String(l.name || l)) : []),
  ]);
  setMapped(features, availability, 'distinct_lender_count', distinctLenders.size, 'derived');
  setMapped(features, availability, 'major_lender_flag', flag01(majorCount > 0), 'derived');
  setMapped(features, availability, 'small_nbfc_flag', flag01(nbfcCount > 0), 'derived');
  setMapped(features, availability, 'payday_lender_flag', flag01(paydayLenderCount > 0), 'derived');
  setMapped(
    features,
    availability,
    'repayment_lender_diversity_ratio',
    safeDiv(features.loan_repayment_lender_count, features.loan_repayment_count, 0),
    'derived'
  );
  setMapped(
    features,
    availability,
    'high_risk_lender_share',
    safeDiv(paydayLenderCount + nbfcCount, Math.max(1, distinctLenders.size), 0),
    'derived'
  );
  setMapped(features, availability, 'upi_credit_count', num(summary.upi_credit_count, 0), 'mapped');
  setMapped(features, availability, 'neft_credit_count', num(summary.neft_credit_count, 0), 'mapped');
  setMapped(features, availability, 'imps_credit_count', num(summary.imps_credit_count, 0), 'mapped');
  setMapped(
    features,
    availability,
    'upi_debit_share',
    safeDiv(features.upi_debit_count, features.debit_count, 0),
    'derived'
  );
  setMapped(
    features,
    availability,
    'cash_txn_share',
    safeDiv(features.cash_withdrawal_count + features.cash_deposit_count, features.total_transaction_count || features.debit_count || 1, 0),
    'derived'
  );
  setMapped(features, availability, 'unique_debit_counterparties', num(summary.unique_debit_counterparties), 'mapped');
  setMapped(features, availability, 'repeat_debit_counterparty_rate', num(summary.repeat_debit_counterparty_rate), 'mapped');
  setMapped(features, availability, 'top_counterparty_concentration', num(summary.top_counterparty_concentration), 'mapped');
  setMapped(features, availability, 'unique_credit_counterparties', num(summary.unique_credit_counterparties), 'mapped');

  setMapped(
    features,
    availability,
    'statement_duration_days',
    num(root.statement_duration_days, (statementMonths || lookback) * 30),
    'derived'
  );
  setMapped(
    features,
    availability,
    'days_since_last_salary',
    daysBetween(salary.last_date || salary.date_range?.end, root.statement_end_date || new Date()),
    'derived'
  );
  setMapped(
    features,
    availability,
    'days_since_last_loan_repayment',
    daysBetween(loanRepay.last_date || loanRepay.date_range?.end, root.statement_end_date || new Date()),
    'derived'
  );
  setMapped(features, availability, 'salary_day_of_month_avg', num(salary.avg_day_of_month), 'mapped');
  setMapped(features, availability, 'salary_day_std', num(salary.day_of_month_std), 'mapped');
  setMapped(features, availability, 'weekend_debit_share', num(summary.weekend_debit_share), 'mapped');
  setMapped(features, availability, 'night_txn_share', num(summary.night_txn_share), 'mapped');

  // Composite ratios & risk flags
  const netAfterEmi =
    monthlyIncome != null ? monthlyIncome - monthlyEmi : null;
  setMapped(features, availability, 'net_income_after_emi', netAfterEmi, 'derived');
  setMapped(
    features,
    availability,
    'disposable_income_ratio',
    safeDiv(netAfterEmi, monthlyIncome, 0),
    'derived'
  );
  setMapped(
    features,
    availability,
    'total_liabilities_to_monthly_income',
    safeDiv(features.total_debt_amount, monthlyIncome, 0),
    'derived'
  );
  setMapped(features, availability, 'income_to_balance_ratio', safeDiv(monthlyIncome, avgBal, 0), 'derived');
  setMapped(
    features,
    availability,
    'payday_debt_to_salary_ratio',
    features.payday_loan_to_salary_ratio,
    'derived'
  );
  setMapped(
    features,
    availability,
    'credit_utilization_proxy',
    safeDiv(features.avg_monthly_debits, avgBal, 0),
    'derived'
  );
  setMapped(
    features,
    availability,
    'expense_coverage_months',
    safeDiv(avgBal, features.avg_monthly_debits, 0),
    'derived'
  );
  setMapped(
    features,
    availability,
    'income_stability_index',
    Math.max(0, 1 - (features.salary_cv || 0)),
    'derived'
  );
  setMapped(
    features,
    availability,
    'overall_financial_health_score',
    num(fd.score ?? dsc.score ?? pts.score),
    'derived'
  );

  setMapped(features, availability, 'high_foir_flag', flag01(foir != null && foir > 0.55), 'derived');
  setMapped(
    features,
    availability,
    'excessive_payday_flag',
    flag01(paydayLenderCount > 3 || num(payday.count, 0) > statementMonths),
    'derived'
  );
  setMapped(
    features,
    availability,
    'zero_savings_flag',
    flag01((features.savings_rate == null || features.savings_rate <= 0) && (avgBal || 0) < (monthlyIncome || 0) * 0.1),
    'derived'
  );
  setMapped(
    features,
    availability,
    'salary_ghost_flag',
    flag01(
      salaryDetected &&
        num(payday.total_amount, 0) > num(salary.total_amount, 0) * 0.8 &&
        num(salary.count, 0) > 0
    ),
    'derived'
  );
  setMapped(features, availability, 'chronic_overdraft_flag', flag01(negDays > 5), 'derived');
  setMapped(features, availability, 'collection_flag', collectionFlag, 'derived');
  setMapped(
    features,
    availability,
    'multi_lender_stress_flag',
    flag01(distinctLenders.size > 4 && paydayDetected),
    'derived'
  );
  setMapped(
    features,
    availability,
    'circular_high_risk_flag',
    flag01(features.circular_risk_level === 3 || (circDetected && features.circular_txn_count > 5)),
    'derived'
  );
  setMapped(
    features,
    availability,
    'irregular_income_flag',
    flag01((features.salary_cv || 0) > 0.4 || features.salary_amount_variance_flag === 1),
    'derived'
  );
  setMapped(
    features,
    availability,
    'balance_drain_flag',
    flag01((features.balance_trend_direction || 0) < 0 && (features.last_3m_vs_prev_3m_balance_ratio || 1) < 0.7),
    'derived'
  );

  // Advanced / meta / bands / stats
  setMapped(
    features,
    availability,
    'salary_utilization_rate',
    safeDiv(features.avg_monthly_debits, monthlyIncome, 0),
    'derived'
  );
  setMapped(
    features,
    availability,
    'payday_bridge_dependency',
    safeDiv(features.payday_loan_count, features.salary_count || 1, 0),
    'derived'
  );
  setMapped(features, availability, 'net_monthly_surplus', netAfterEmi, 'derived');
  setMapped(
    features,
    availability,
    'credit_quality_score',
    num(fd.score, Math.max(0, 100 - bounceCount * 10 - negDays * 2)),
    'derived'
  );
  setMapped(
    features,
    availability,
    'lender_risk_score',
    Math.min(100, paydayLenderCount * 15 + nbfcCount * 5),
    'derived'
  );
  setMapped(
    features,
    availability,
    'income_source_diversity',
    shannonEntropy(
      [
        num(salary.total_amount, 0),
        num(customerPay.total_amount, 0),
        num(investment.total_amount, 0),
        num(cashDep.total_amount, 0),
      ].filter((n) => n > 0)
    ),
    'derived'
  );
  setMapped(
    features,
    availability,
    'repayment_stress_ratio',
    safeDiv(totalEmiBounce + bounceCount, Math.max(1, totalEmi), 0),
    'derived'
  );
  setMapped(features, availability, 'cash_cycle_days', num(summary.cash_cycle_days), 'mapped');
  setMapped(
    features,
    availability,
    'payday_escalation_trend',
    linearSlope(paydayAmts.length ? paydayAmts : [0]),
    'derived'
  );
  setMapped(
    features,
    availability,
    'emi_to_payday_ratio',
    safeDiv(monthlyEmi, safeDiv(num(payday.total_amount, 0), statementMonths || 1, 0), 0),
    'derived'
  );
  setMapped(features, availability, 'balance_recovery_speed', num(summary.balance_recovery_speed), 'mapped');
  setMapped(features, availability, 'salary_advance_count', num(summary.salary_advance_count, 0), 'mapped');
  setMapped(features, availability, 'early_salary_draw_flag', flag01(num(summary.salary_advance_count, 0) > 0), 'derived');
  setMapped(features, availability, 'debt_service_trend', linearSlope([monthlyEmi]), 'derived');
  setMapped(
    features,
    availability,
    'inflow_concentration_ratio',
    safeDiv(num(salary.total_amount, 0), features.total_credits || 1, 0),
    'derived'
  );
  setMapped(features, availability, 'payday_loan_amount_growth', features.payday_escalation_trend, 'derived');
  setMapped(
    features,
    availability,
    'months_since_first_payday',
    payday.date_range?.start
      ? Math.max(0, Math.round(daysBetween(payday.date_range.start, new Date()) / 30))
      : null,
    'derived'
  );
  setMapped(features, availability, 'avg_lender_confidence', mean(confs), 'derived');

  const txnCount =
    num(root.total_transaction_count ?? summary.total_transaction_count) ??
    (features.credit_count || 0) + (features.debit_count || 0);
  setMapped(features, availability, 'total_transaction_count', txnCount, 'mapped');
  setMapped(features, availability, 'avg_txn_per_day', safeDiv(txnCount, days, 0), 'derived');
  const activeMonths = features.statement_months_active || monthly.length || statementMonths;
  setMapped(
    features,
    availability,
    'data_completeness_score',
    safeDiv(activeMonths, statementMonths || lookback, thin ? 0.85 : 0),
    'derived'
  );
  setMapped(
    features,
    availability,
    'account_age_proxy_months',
    num(root.account_age_months, statementMonths),
    'derived'
  );

  setMapped(
    features,
    availability,
    'discipline_band_very_high_risk',
    flag01(features.financial_discipline_band_code === 1),
    'derived'
  );
  setMapped(
    features,
    availability,
    'discipline_band_high_risk',
    flag01(features.financial_discipline_band_code === 2),
    'derived'
  );
  setMapped(
    features,
    availability,
    'savings_band_negligible',
    flag01((features.savings_rate || 0) <= 0.01),
    'derived'
  );
  setMapped(
    features,
    availability,
    'debt_band_very_high_risk',
    flag01(features.debt_service_band_code === 1),
    'derived'
  );
  setMapped(
    features,
    availability,
    'recurring_band_very_high_risk',
    flag01(features.recurring_band_code === 1),
    'derived'
  );

  // Statistical
  setMapped(features, availability, 'monthly_credit_skewness', skewness(creditVals), 'derived');
  setMapped(features, availability, 'monthly_debit_skewness', skewness(debitVals), 'derived');
  const sortedBal = [...balVals].sort((a, b) => a - b);
  setMapped(
    features,
    availability,
    'balance_percentile_25',
    sortedBal.length
      ? sortedBal[Math.floor((sortedBal.length - 1) * 0.25)]
      : null,
    'derived'
  );
  const allAmts = [...creditVals, ...debitVals];
  setMapped(features, availability, 'transaction_amount_entropy', shannonEntropy(allAmts), 'derived');
  setMapped(features, availability, 'salary_percentile_rank', num(salary.percentile_rank), 'mapped');

  // Leave composites/interactions for compositeScores
  for (const name of COMPOSITE_AND_INTERACTION) {
    features[name] = null;
    availability[name] = 'unavailable';
  }

  const aaReportSubset = {
    avg_balance: avgBal || 0,
    bounce_count: bounceCount || 0,
    negative_balance_days: negDays || 0,
    salary_credit_consistency_pct: Math.round((features.salary_regularity_score || 0) * 100),
    flagged_categories_found: Array.isArray(thin?.flagged_categories_found)
      ? thin.flagged_categories_found
      : fraudFlagged.map((f) => f.name || f.code).filter(Boolean),
    estimated_monthly_income: monthlyIncome || 0,
    data_completeness_score: features.data_completeness_score,
    total_transaction_count: txnCount,
    salary_cv: features.salary_cv,
    foir: features.foir,
    collection_flag: features.collection_flag,
    chronic_overdraft_flag: features.chronic_overdraft_flag,
    payday_loan_detected: features.payday_loan_detected,
    payday_loan_lender_count: features.payday_loan_lender_count,
    excessive_payday_flag: features.excessive_payday_flag,
    circular_txn_detected: features.circular_txn_detected,
    circular_high_risk_flag: features.circular_high_risk_flag,
    salary_ghost_flag: features.salary_ghost_flag,
    zero_savings_flag: features.zero_savings_flag,
    high_foir_flag: features.high_foir_flag,
    fraud_high_severity_count: features.fraud_high_severity_count,
    emi_bounce_rate: features.emi_bounce_rate,
    multi_lender_stress_flag: features.multi_lender_stress_flag,
    multi_employer_flag: features.multi_employer_flag,
    salary_vendor_count: features.salary_vendor_count,
    amb_charges_count: features.amb_charges_count,
    balance_drain_flag: features.balance_drain_flag,
    income_source_diversity: features.income_source_diversity,
  };

  return {
    features,
    availability,
    aaReportSubset,
    sourceShape: hasRich ? 'rich' : 'thin',
  };
}

module.exports = {
  extractBankFeatures,
  unwrapBankPayload,
  bandCode,
  circularRiskLevel,
  COMPOSITE_AND_INTERACTION,
};
