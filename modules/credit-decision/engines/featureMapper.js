/**
 * Map CIBIL + AA/bank reports into the 504-feature vector (+ legacy aliases).
 * When feature_vector_v2 is enabled (or shadow), runs bank/bureau extractors,
 * transforms, and composite scores. Critical overrides are evaluated by the
 * tiered engine (shadow vs enforce).
 */

const { extractBankFeatures } = require('../features/bankFeatureExtractor');
const { extractBureauFeatures } = require('../features/bureauFeatureExtractor');
const { applyRuntimeTransforms } = require('../features/featureTransforms');
const { applyCompositeScores } = require('../features/compositeScores');
const { isUsableBureauHit } = require('../utils/cibilNormalizer');
const {
  FEATURE_SCHEMA_VERSION,
  emptyFeatureVector,
  ALL_FEATURE_NAMES,
} = require('../features/featureSchema');

const HIGH_RISK_AA_CATEGORIES = new Set([
  'gambling',
  'betting',
  'crypto_high_frequency',
  'mule',
  'layering',
  'fraud',
]);

function num(value, fallback = null) {
  if (value == null || value === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function flag01(condition) {
  return condition ? 1 : 0;
}

function setFeature(features, availability, name, value, source = 'mapped') {
  if (value === undefined || value === null) {
    if (availability[name] == null) availability[name] = 'unavailable';
    return;
  }
  features[name] = value;
  availability[name] = source;
}

function mergeFeatures(target, targetAvail, source, sourceAvail) {
  for (const [name, value] of Object.entries(source || {})) {
    const src = sourceAvail?.[name] || 'mapped';
    if (value === undefined || value === null) {
      if (targetAvail[name] == null) targetAvail[name] = 'unavailable';
      continue;
    }
    // Prefer mapped/derived over unavailable; do not overwrite mapped with derived if already set
    if (targetAvail[name] === 'mapped' && src === 'derived') continue;
    target[name] = value;
    targetAvail[name] = src;
  }
}

function featureVectorMode(breConfig) {
  const cfg = breConfig?.feature_vector_v2 || {};
  if (cfg.enabled === false) return 'legacy';
  if (cfg.enforce === true) return 'enforce';
  if (cfg.shadow === true || cfg.enabled === true) return 'shadow';
  // Default: shadow once module is present so vectors persist without changing live verdicts
  return 'shadow';
}

/**
 * Legacy thin mapper (pre-v2) — kept for fallback / comparison.
 */
function buildLegacyFeatureVector({
  cibilReport = null,
  aaReport = null,
  breConfig = null,
  context = {},
} = {}) {
  const features = {};
  const availability = {};
  const hasBureau = isUsableBureauHit(cibilReport);
  const hasBank = Boolean(aaReport);

  if (cibilReport?.bureau_pull_failed || (!hasBureau && cibilReport)) {
    setFeature(features, availability, 'num_bureaus_pulled', 0, 'derived');
  } else if (hasBureau) {
    const score = num(cibilReport.score);
    const isNtc = Boolean(cibilReport.is_new_to_credit) || score == null;
    const dpd90 = num(cibilReport.dpd_90_count, 0);
    const dpd30 = num(cibilReport.dpd_30_count, 0);
    const currentDpd =
      dpd90 > 0 ? 90 : dpd30 > 0 ? 30 : num(cibilReport.current_dpd_status, 0);

    if (!isNtc && score != null) {
      setFeature(features, availability, 'bureau_score', score, 'mapped');
    } else {
      setFeature(features, availability, 'bureau_score', null);
    }
    setFeature(features, availability, 'num_bureaus_pulled', 1, 'derived');
    setFeature(features, availability, 'current_dpd_status', currentDpd, 'derived');
    setFeature(features, availability, 'num_times_90plus_dpd_last_12m', dpd90, 'mapped');
    setFeature(features, availability, 'num_times_90plus_dpd_last_24m', dpd90, 'derived');
    setFeature(features, availability, 'is_new_to_credit', flag01(isNtc), 'mapped');
    setFeature(
      features,
      availability,
      'has_settlement_or_writeoff_flag',
      flag01(cibilReport.has_settlement_or_writeoff),
      'mapped'
    );
    setFeature(
      features,
      availability,
      'has_active_npa_flag',
      flag01(cibilReport.has_active_npa),
      'mapped'
    );
    setFeature(features, availability, 'has_bankruptcy_flag', null);
    setFeature(features, availability, 'num_suit_filed_accounts', null);
    setFeature(features, availability, 'num_willful_default_accounts', null);
    setFeature(features, availability, 'num_repossession_accounts', null);
    setFeature(features, availability, 'num_accounts_sent_to_recovery_agent', null);
    setFeature(features, availability, 'months_since_last_recovery_action', null);
    setFeature(features, availability, 'guarantor_default_flag', null);
    setFeature(features, availability, 'identity_mismatch_flag', null);

    const enquiries = num(cibilReport.enquiries_last_90_days, 0);
    setFeature(features, availability, 'num_inquiries_last_3m', enquiries, 'derived');
    setFeature(features, availability, 'num_inquiries_last_6m', enquiries, 'derived');
    const activeLoans = num(cibilReport.active_loans_count, 0);
    setFeature(features, availability, 'num_loan_accounts', activeLoans, 'mapped');
    setFeature(features, availability, 'active_loans_count', activeLoans, 'mapped');

    const maxActive = breConfig?.bureau_red_flags?.max_active_loans ?? 4;
    const util = num(
      cibilReport.overall_credit_utilization_ratio ?? cibilReport.credit_utilization_percent,
      null
    );
    if (util != null) {
      setFeature(
        features,
        availability,
        'overall_credit_utilization_ratio',
        util > 1 ? util / 100 : util,
        'mapped'
      );
    } else {
      setFeature(features, availability, 'overall_credit_utilization_ratio', null);
    }
    const overleveraged =
      activeLoans > maxActive ||
      (features.overall_credit_utilization_ratio != null &&
        features.overall_credit_utilization_ratio > 0.75);
    setFeature(features, availability, 'overleveraged_flag', flag01(overleveraged), 'derived');
    const historyMonths = num(cibilReport.credit_history_length_months, null);
    setFeature(features, availability, 'credit_history_length_months', historyMonths);
    setFeature(
      features,
      availability,
      'is_thin_file',
      historyMonths != null ? flag01(historyMonths < 12 && activeLoans <= 1) : null,
      historyMonths != null ? 'derived' : 'unavailable'
    );
    const onTime = num(cibilReport.pct_payments_on_time ?? cibilReport.on_time_payments_percent, null);
    setFeature(
      features,
      availability,
      'pct_payments_on_time',
      onTime != null && onTime > 1 ? onTime : onTime != null ? onTime * 100 : null
    );
    setFeature(
      features,
      availability,
      'worst_dpd_last_12m',
      currentDpd > 0 ? currentDpd : dpd30 > 0 ? 30 : 0,
      'derived'
    );
    setFeature(features, availability, 'num_defaults', flag01(cibilReport.has_settlement_or_writeoff), 'derived');
    setFeature(features, availability, 'num_settled_accounts', flag01(cibilReport.has_settlement_or_writeoff), 'derived');
    setFeature(features, availability, 'num_charge_off_accounts', null);
    setFeature(features, availability, 'num_restructured_accounts', null);
    setFeature(features, availability, 'score_trend_6m', null);
    setFeature(features, availability, 'num_ncr_flagged_accounts', null);
    setFeature(features, availability, 'account_count_mismatch_across_bureaus', null);
    setFeature(features, availability, 'balance_mismatch_across_bureaus', null);
    setFeature(features, availability, 'num_two_wheeler_loans', null);
    setFeature(features, availability, 'num_auto_loans', null);
    setFeature(features, availability, 'num_vehicle_loans', null);
    setFeature(features, availability, 'secured_to_unsecured_balance_ratio', null);
    setFeature(features, availability, 'foir_bureau', null);

    const reportDate = context.bureau_report_date || cibilReport.report_date || cibilReport.score_date;
    if (reportDate) {
      const days = Math.floor((Date.now() - new Date(reportDate).getTime()) / (24 * 60 * 60 * 1000));
      setFeature(features, availability, 'report_freshness_days', Number.isFinite(days) ? days : null, 'derived');
    } else {
      setFeature(features, availability, 'report_freshness_days', null);
    }
  } else {
    setFeature(features, availability, 'num_bureaus_pulled', 0, 'derived');
  }

  if (hasBank) {
    const lookback = breConfig?.aa_rules?.lookback_months ?? 6;
    setFeature(features, availability, 'statement_months', lookback, 'derived');
    setFeature(features, availability, 'data_completeness_score', num(aaReport.data_completeness_score, 0.85), 'derived');
    setFeature(features, availability, 'total_transaction_count', num(aaReport.total_transaction_count, null));
    const negDays = num(aaReport.negative_balance_days, 0);
    setFeature(features, availability, 'days_negative_balance', negDays, 'mapped');
    setFeature(features, availability, 'chronic_overdraft_flag', flag01(negDays > 5), 'derived');
    const bounce = num(aaReport.bounce_count, 0);
    setFeature(features, availability, 'inward_bounce_count', bounce, 'mapped');
    setFeature(features, availability, 'avg_balance', num(aaReport.avg_balance, 0), 'mapped');
    const salaryPct = num(aaReport.salary_credit_consistency_pct, 0);
    setFeature(features, availability, 'salary_regularity_score', salaryPct / 100, 'derived');
    const flagged = Array.isArray(aaReport.flagged_categories_found)
      ? aaReport.flagged_categories_found
      : [];
    const highFraud = flagged.filter((c) => HIGH_RISK_AA_CATEGORIES.has(String(c).toLowerCase())).length;
    setFeature(features, availability, 'fraud_high_severity_count', highFraud, 'derived');
    setFeature(features, availability, 'collection_flag', flag01(flagged.includes('collection')), 'derived');
    const income = num(aaReport.estimated_monthly_income, null);
    setFeature(features, availability, 'monthly_income_avg', income);
    setFeature(features, availability, 'estimated_monthly_income', income);

    [
      'salary_ghost_flag',
      'circular_high_risk_flag',
      'circular_txn_detected',
      'payday_loan_detected',
      'payday_loan_lender_count',
      'excessive_payday_flag',
      'multi_lender_stress_flag',
      'foir',
      'zero_savings_flag',
      'high_foir_flag',
      'salary_cv',
      'multi_employer_flag',
      'salary_vendor_count',
      'amb_charges_count',
      'balance_drain_flag',
      'emi_bounce_rate',
      'income_source_diversity',
      'overall_creditworthiness_index',
    ].forEach((name) => {
      if (aaReport[name] != null) setFeature(features, availability, name, aaReport[name], 'mapped');
      else setFeature(features, availability, name, null);
    });

    if (features.foir == null && income && context.declared_obligations_monthly) {
      setFeature(
        features,
        availability,
        'foir',
        num(context.declared_obligations_monthly) / income,
        'derived'
      );
    }

    if (features.overall_creditworthiness_index == null) {
      let idx = 50;
      idx += Math.min(25, (salaryPct / 100) * 25);
      idx -= Math.min(20, bounce * 4);
      idx -= Math.min(20, negDays * 2);
      idx -= highFraud * 15;
      if (num(aaReport.avg_balance, 0) >= (breConfig?.aa_rules?.min_avg_balance ?? 1500)) idx += 10;
      setFeature(
        features,
        availability,
        'overall_creditworthiness_index',
        Math.max(0, Math.min(100, Math.round(idx))),
        'derived'
      );
    }
  }

  const declaredIncome = num(context.declared_monthly_income ?? context.declaredMonthlyIncome, null);
  const requested = num(context.requested_amount ?? context.requestedAmount, null);
  if (declaredIncome && requested) {
    setFeature(features, availability, 'loan_amount_to_income_ratio', requested / declaredIncome, 'derived');
  } else if (features.monthly_income_avg && requested) {
    setFeature(
      features,
      availability,
      'loan_amount_to_income_ratio',
      requested / features.monthly_income_avg,
      'derived'
    );
  } else {
    setFeature(features, availability, 'loan_amount_to_income_ratio', null);
  }

  if (features.foir != null && features.foir_bureau != null) {
    setFeature(features, availability, 'foir_abs_diff', Math.abs(features.foir - features.foir_bureau), 'derived');
  } else {
    setFeature(features, availability, 'foir_abs_diff', null);
  }

  const notEvaluatedFeatures = Object.keys(availability).filter((k) => availability[k] === 'unavailable');
  return {
    features,
    availability,
    notEvaluatedFeatures,
    hasBureau,
    hasBank,
    product: context.product || context.loan_product || null,
    featureSchemaVersion: null,
    mode: 'legacy',
  };
}

/**
 * Full v2 vector: 300 bank + 204 bureau + composites.
 */
function buildV2FeatureVector({
  cibilReport = null,
  aaReport = null,
  breConfig = null,
  context = {},
  rawBankJson = null,
  rawBureauJson = null,
} = {}) {
  const base = emptyFeatureVector();
  const features = base.features;
  const availability = base.availability;
  const hasBureau = isUsableBureauHit(cibilReport);
  const hasBank = Boolean(aaReport || rawBankJson);

  const lookback = breConfig?.aa_rules?.lookback_months ?? 6;

  if (hasBureau) {
    const bureau = extractBureauFeatures(cibilReport, rawBureauJson || cibilReport?.raw_report_json, {
      bureauReportDate: context.bureau_report_date || cibilReport.report_date || cibilReport.score_date,
      declaredMonthlyIncome: context.declared_monthly_income ?? context.declaredMonthlyIncome,
    });
    mergeFeatures(features, availability, bureau.features, bureau.availability);

    // Legacy aliases expected by rule pack
    setFeature(
      features,
      availability,
      'num_loan_accounts',
      features.active_accounts ?? cibilReport.active_loans_count ?? null,
      'derived'
    );
    setFeature(
      features,
      availability,
      'active_loans_count',
      features.active_accounts ?? cibilReport.active_loans_count ?? null,
      'derived'
    );
    setFeature(
      features,
      availability,
      'has_settlement_or_writeoff_flag',
      flag01(cibilReport.has_settlement_or_writeoff || (features.num_settled_accounts || 0) > 0),
      'derived'
    );
    setFeature(
      features,
      availability,
      'has_active_npa_flag',
      flag01(cibilReport.has_active_npa || (features.current_dpd_status || 0) >= 90),
      'derived'
    );
    setFeature(
      features,
      availability,
      'num_vehicle_loans',
      (features.num_auto_loans || 0) + (features.num_two_wheeler_loans || 0),
      'derived'
    );
  } else {
    setFeature(features, availability, 'num_bureaus_pulled', 0, 'derived');
  }

  if (hasBank) {
    // Prefer analyser-shaped analysis_report (type1 mapped) over raw AA txn trees
    const bankPayload =
      rawBankJson ||
      aaReport?.analysis_report ||
      (aaReport?.raw_report && (aaReport.raw_report.summary || aaReport.raw_report.monthly_breakup)
        ? aaReport.raw_report
        : null) ||
      aaReport?.raw_report ||
      aaReport;
    const bank = extractBankFeatures(bankPayload, {
      lookbackMonths: lookback,
      thinAaReport: aaReport,
    });
    mergeFeatures(features, availability, bank.features, bank.availability);

    // Ensure thin AA aliases
    if (aaReport) {
      setFeature(features, availability, 'avg_balance', num(aaReport.avg_balance, features.avg_eod_balance), 'mapped');
      setFeature(
        features,
        availability,
        'estimated_monthly_income',
        num(aaReport.estimated_monthly_income, features.monthly_income_avg),
        'mapped'
      );
    }
  }

  let transformed = applyRuntimeTransforms(features, availability);
  transformed = applyCompositeScores(transformed.features, transformed.availability);

  // Application context
  const declaredIncome = num(context.declared_monthly_income ?? context.declaredMonthlyIncome, null);
  const requested = num(context.requested_amount ?? context.requestedAmount, null);
  if (declaredIncome && requested) {
    setFeature(transformed.features, transformed.availability, 'loan_amount_to_income_ratio', requested / declaredIncome, 'derived');
  } else if (transformed.features.monthly_income_avg && requested) {
    setFeature(
      transformed.features,
      transformed.availability,
      'loan_amount_to_income_ratio',
      requested / transformed.features.monthly_income_avg,
      'derived'
    );
  }

  if (transformed.features.foir != null && transformed.features.foir_bureau != null) {
    setFeature(
      transformed.features,
      transformed.availability,
      'foir_abs_diff',
      Math.abs(transformed.features.foir - transformed.features.foir_bureau),
      'derived'
    );
  }

  const notEvaluatedFeatures = ALL_FEATURE_NAMES.filter(
    (k) => transformed.availability[k] === 'unavailable'
  );

  const mappedCount = ALL_FEATURE_NAMES.filter(
    (k) =>
      transformed.availability[k] === 'mapped' || transformed.availability[k] === 'derived'
  ).length;

  return {
    features: transformed.features,
    availability: transformed.availability,
    notEvaluatedFeatures,
    hasBureau,
    hasBank,
    product: context.product || context.loan_product || null,
    featureSchemaVersion: FEATURE_SCHEMA_VERSION,
    mappedFeatureCount: mappedCount,
    totalFeatureCount: ALL_FEATURE_NAMES.length,
    mode: 'v2',
  };
}

function buildFeatureVector(opts = {}) {
  const mode = featureVectorMode(opts.breConfig);
  if (mode === 'legacy') {
    return buildLegacyFeatureVector(opts);
  }
  const v2 = buildV2FeatureVector(opts);
  v2.rolloutMode = mode; // shadow | enforce
  // Always compute legacy side-by-side in shadow for verdict-diff logging
  if (mode === 'shadow') {
    v2.legacyShadow = buildLegacyFeatureVector(opts);
  }
  return v2;
}

function isFeatureAvailable(availability, name) {
  return availability[name] === 'mapped' || availability[name] === 'derived';
}

module.exports = {
  buildFeatureVector,
  buildLegacyFeatureVector,
  buildV2FeatureVector,
  isFeatureAvailable,
  featureVectorMode,
  HIGH_RISK_AA_CATEGORIES,
  FEATURE_SCHEMA_VERSION,
};
