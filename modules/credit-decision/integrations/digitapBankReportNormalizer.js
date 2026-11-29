/**
 * Digitap Bank Data normalizer.
 * Maps live AA type1 reports (and legacy analyser JSON) into thin aaReport + bank features.
 */

const { extractBankFeatures } = require('../features/bankFeatureExtractor');
const { isType1AaReport, mapDigitapAaType1 } = require('./digitapAaType1Mapper');

/**
 * Mapping is ON by default for real AA type1 JSON.
 * Set DIGITAP_BANK_MAPPING_ENABLED=false to force Stage-1 persist-only.
 */
function isMappingEnabled(rawReport) {
  const flag = String(process.env.DIGITAP_BANK_MAPPING_ENABLED || '').toLowerCase();
  if (flag === 'false' || flag === '0' || flag === 'off') return false;
  if (flag === 'true' || flag === '1' || flag === 'on') return true;
  return isType1AaReport(rawReport);
}

/**
 * @returns {{ ready: boolean, aaReport: object|null, reason: string|null, stage?: number, bankFeatures?: object, featureAvailability?: object, ui?: object }}
 */
function normalizeDigitapBankReport(rawReport) {
  if (!isMappingEnabled(rawReport)) {
    return {
      ready: false,
      aaReport: null,
      reason: 'DIGITAP_BANK_REPORT_MAPPING_PENDING',
      stage: 1,
    };
  }

  let analyticsInput = rawReport;
  let thinOverride = null;
  let ui = null;
  let type1Mapped = false;

  if (isType1AaReport(rawReport)) {
    const mapped = mapDigitapAaType1(rawReport);
    if (!mapped.ready) {
      return {
        ready: false,
        aaReport: null,
        reason: 'DIGITAP_BANK_REPORT_MAPPING_PENDING',
        stage: 2,
        ui: mapped.ui || null,
      };
    }
    analyticsInput = mapped.analyticsPayload;
    thinOverride = mapped.aaReportSubset;
    ui = mapped.ui;
    type1Mapped = true;
  }

  const extracted = extractBankFeatures(analyticsInput, {
    lookbackMonths: Number(analyticsInput?.statement_months) || 6,
    thinAaReport: thinOverride,
  });
  const subset = extracted.aaReportSubset || thinOverride;

  if (
    !subset ||
    [subset.avg_balance, subset.bounce_count, subset.negative_balance_days, subset.estimated_monthly_income].some(
      (v) => v == null
    )
  ) {
    const report = rawReport?.report || rawReport?.model || rawReport || {};
    const summary = report.summary || report.analytics || report.account_summary || {};
    const avg =
      summary.avg_balance ??
      summary.average_balance ??
      summary.avg_monthly_balance ??
      report.avg_balance;
    const bounce = summary.bounce_count ?? report.bounce_count;
    const negDays = summary.negative_balance_days ?? report.negative_balance_days;
    const salaryPct =
      summary.salary_credit_consistency_pct ?? report.salary_credit_consistency_pct;
    const income =
      summary.estimated_monthly_income ??
      summary.monthly_income ??
      report.estimated_monthly_income;

    if ([avg, bounce, negDays, salaryPct, income].some((v) => v == null || v === '')) {
      return {
        ready: false,
        aaReport: null,
        reason: 'DIGITAP_BANK_REPORT_MAPPING_PENDING',
        stage: 2,
        bankFeatures: extracted.features,
        ui,
      };
    }

    return {
      ready: true,
      reason: null,
      stage: 2,
      bankFeatures: extracted.features,
      featureAvailability: extracted.availability,
      ui,
      aaReport: {
        avg_balance: Number(avg) || 0,
        bounce_count: Number(bounce) || 0,
        negative_balance_days: Number(negDays) || 0,
        salary_credit_consistency_pct: Number(salaryPct) || 0,
        flagged_categories_found: summary.flagged_categories_found || [],
        estimated_monthly_income: Number(income) || 0,
        mapping_pending: false,
        source_shape: type1Mapped ? 'digitap_aa_type1' : 'legacy_thin',
        raw_report: report,
        analysis_report: analyticsInput,
        ui,
      },
    };
  }

  return {
    ready: true,
    reason: null,
    stage: 2,
    bankFeatures: extracted.features,
    featureAvailability: extracted.availability,
    ui,
    aaReport: {
      ...subset,
      mapping_pending: false,
      source_shape: type1Mapped ? 'digitap_aa_type1' : extracted.sourceShape,
      raw_report: rawReport?.report || rawReport?.model || rawReport || {},
      analysis_report: analyticsInput,
      ui,
    },
  };
}

function redactBankReportForAdmin(rawReport) {
  const clone = JSON.parse(JSON.stringify(rawReport || {}));

  const maskString = (s) => {
    const str = String(s);
    if (str.length <= 4) return '****';
    return `${str.slice(0, 2)}****${str.slice(-2)}`;
  };

  const SENSITIVE_KEYS =
    /account|pan|mobile|phone|email|address|ifsc|vpa|narration|description|beneficiary|holder|customer/i;

  function walk(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    for (const [k, v] of Object.entries(node)) {
      if (v == null) continue;
      if (typeof v === 'string' && SENSITIVE_KEYS.test(k)) {
        node[k] = maskString(v);
      } else if (typeof v === 'object') {
        walk(v);
      }
    }
  }

  walk(clone);
  return clone;
}

module.exports = {
  normalizeDigitapBankReport,
  redactBankReportForAdmin,
  isMappingEnabled,
};
