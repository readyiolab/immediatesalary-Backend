/**
 * Normalize DB CIBIL / Digitap CRIF row into graph CibilReport shape.
 * Preserves legacy contract and adds tradelines / rich CRIF scalars so the
 * 204-feature bureau extractor can reach stored columns.
 */

const { mapDigitapCrifResponse } = require('../integrations/digitapCrifMapper');

function parseRaw(raw) {
  if (!raw) return {};
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function isUsableBureauHit(report) {
  if (!report || report.bureau_pull_failed) return false;
  const code = Number(report.provider_result_code);
  if (code === 101 || code === 102) return true;
  if (report.score != null && Number.isFinite(Number(report.score))) return true;
  if (Array.isArray(report.tradelines) && report.tradelines.length > 0) return true;
  if (Array.isArray(report.accounts) && report.accounts.length > 0) return true;
  return false;
}

function normalizeCibilFromDb(loaded) {
  if (!loaded?.available) {
    return {
      score: null,
      dpd_30_count: null,
      dpd_90_count: null,
      active_loans_count: null,
      enquiries_last_90_days: null,
      has_settlement_or_writeoff: null,
      has_active_npa: null,
      is_new_to_credit: false,
      bureau_pull_failed: true,
      accounts: [],
      tradelines: [],
    };
  }

  const raw = loaded.raw || {};
  const vendorRaw = parseRaw(raw.raw_report_json);
  let tradelines = [];
  let mappedExtra = {};
  if (vendorRaw && Object.keys(vendorRaw).length) {
    try {
      const mapped = mapDigitapCrifResponse(vendorRaw);
      tradelines = mapped.tradelines || [];
      mappedExtra = {
        provider_result_code: mapped.resultCode,
        score_trends: mapped.mapped?.score_trends || null,
        identity_variations: mapped.mapped?.identity_variations || null,
      };
    } catch {
      tradelines = [];
    }
  }

  const dpd = Number(raw.days_past_due || 0);
  const resultCode = Number(raw.provider_result_code ?? mappedExtra.provider_result_code ?? NaN);

  return {
    score: loaded.score != null ? Number(loaded.score) : null,
    dpd_30_count: Number(loaded.delinquencies ?? raw.late_payments_count ?? 0),
    dpd_90_count: dpd >= 90 ? 1 : 0,
    active_loans_count: Number(loaded.existing_loans ?? raw.active_accounts ?? 0),
    enquiries_last_90_days: Number(
      raw.inquiries_last_30_days != null
        ? raw.inquiries_last_30_days * 3
        : raw.hard_inquiries_6months ?? loaded.enquiries_last_6m ?? 0
    ),
    hard_inquiries_6months: Number(raw.hard_inquiries_6months ?? 0),
    inquiries_last_30_days: Number(raw.inquiries_last_30_days ?? 0),
    total_overdue_amount: Number(raw.total_overdue_amount ?? 0),
    overdue_accounts_count: Number(raw.overdue_accounts_count ?? 0),
    settlements_count: Number(raw.settlements_count ?? 0),
    unsecured_loans: Number(raw.unsecured_loans ?? 0),
    active_accounts: Number(raw.active_accounts ?? loaded.existing_loans ?? 0),
    credit_utilization_percent: Number(raw.credit_utilization_percent ?? NaN) || null,
    overall_credit_utilization_ratio:
      Number(raw.credit_utilization_percent ?? NaN) > 0
        ? Number(raw.credit_utilization_percent) / 100
        : null,
    credit_history_length_months: Number(raw.credit_history_length_months ?? NaN) || null,
    on_time_payments_percent: Number(raw.on_time_payments_percent ?? NaN) || null,
    pct_payments_on_time: Number(raw.on_time_payments_percent ?? NaN) || null,
    report_date: raw.report_date || raw.score_date || null,
    score_date: raw.score_date || raw.report_date || null,
    has_settlement_or_writeoff: (raw.settlements_count ?? 0) > 0,
    has_active_npa: Boolean(raw.has_active_npa) || dpd >= 90,
    is_new_to_credit: resultCode === 102 || loaded.score == null,
    provider: raw.provider || null,
    provider_result_code: Number.isFinite(resultCode) ? resultCode : null,
    score_trends: mappedExtra.score_trends || null,
    identity_variations: mappedExtra.identity_variations || null,
    raw_report_json: vendorRaw,
    accounts: tradelines,
    tradelines,
  };
}

function normalizeAaFromBankAnalysis(bankResult) {
  if (!bankResult?.available) {
    return {
      avg_balance: 0,
      bounce_count: 0,
      negative_balance_days: 0,
      salary_credit_consistency_pct: 0,
      flagged_categories_found: [],
      estimated_monthly_income: 0,
    };
  }

  const report = bankResult.analysis_report || {};
  return {
    avg_balance: bankResult.avg_monthly_balance ?? 0,
    bounce_count: bankResult.bounce_count ?? 0,
    negative_balance_days: report.negative_balance_days ?? 0,
    salary_credit_consistency_pct:
      report.salary_credit_consistency_pct ?? (bankResult.salary_credits ? 80 : 50),
    flagged_categories_found: report.flagged_categories_found || [],
    estimated_monthly_income: report.estimated_monthly_income ?? 0,
    analysis_report: report,
    raw_report: report,
    data_completeness_score: report.data_completeness_score,
    total_transaction_count: report.total_transaction_count,
  };
}

module.exports = {
  normalizeCibilFromDb,
  normalizeAaFromBankAnalysis,
  isUsableBureauHit,
};
