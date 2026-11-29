/**
 * Loan term fallbacks when CAM particulars are empty.
 * SSOT for staff-edited values is CAM; this file only supplies bounds + calc helpers.
 * Applications may still store inert product_id = 1 for history.
 */
const { getCamPolicyDefaults } = require('../modules/admin/config/camPolicyDefaults');
const {
  indiaTodayISO,
  addCalendarDays,
  calendarDaysBetween,
  ensureNotSunday,
} = require('../utils/date/indiaCalendar');

/** Historical column value only — not a catalog id. */
const INERT_PRODUCT_ID = 1;

const DEPRECATED_SATELLITE_FEE_CODES = new Set([
  'platform_fee',
  'verification_charges',
  'convenience_charges',
  'processing_fee',
  'other_charges',
]);

function isActivatableFeeCode(feeCode) {
  return feeCode && !DEPRECATED_SATELLITE_FEE_CODES.has(feeCode);
}

function getLoanTerms() {
  const d = getCamPolicyDefaults();
  const adminFee = Number(d.admin_fee_pct_fallback) || 10;
  return {
    inert_product_id: INERT_PRODUCT_ID,
    scheme_code: d.scheme_code || 'SALARY_ADVANCE',
    scheme_name: d.scheme_name || 'Salary Advance Loan',
    amount_min: Number(d.amount_min) || 2000,
    amount_max: Number(d.amount_max) || Number(d.product_max_fallback) || 50000,
    tenure_min_days: Number(d.tenure_min_days) || 5,
    tenure_max_days: Number(d.tenure_max_days) || 45,
    roi_pct_daily: Number(d.roi_pct) || 1,
    roi_min_daily: Number(d.roi_min_daily) || 0.5,
    roi_max_daily: Number(d.roi_max_daily) || 2,
    repayment_type: d.repayment_type || 'one_time',
    admin_fee_pct: adminFee,
    gst_pct: Number(d.gst_pct) || 18,
    fees: [
      {
        fee_code: 'process_fee',
        fee_name: 'Platform Fee',
        fee_type: 'percentage',
        min_value: 0,
        max_value: 100,
        default_value: adminFee,
        is_mandatory: 1,
        is_deducted_upfront: 1,
      },
    ],
  };
}

/** Shape kept for legacy call sites that still expect product-like fields. */
function asLegacyProductShape(terms = getLoanTerms()) {
  return {
    id: terms.inert_product_id,
    product_code: terms.scheme_code,
    product_name: terms.scheme_name,
    min_amount: terms.amount_min,
    max_amount: terms.amount_max,
    min_tenure_days: terms.tenure_min_days,
    max_tenure_days: terms.tenure_max_days,
    min_interest_rate_daily: terms.roi_min_daily,
    max_interest_rate_daily: terms.roi_max_daily,
    default_interest_rate_daily: terms.roi_pct_daily,
    repayment_type: terms.repayment_type,
    is_active: 1,
    is_default: 1,
    fees: (terms.fees || []).map((f) => ({ ...f })),
  };
}

function sqlString(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

/** Inline SELECT expressions formerly from tbl_loan_products. */
function loanTermsSelectSql() {
  const t = getLoanTerms();
  return [
    `${sqlString(t.scheme_name)} AS product_name`,
    `${sqlString(t.scheme_code)} AS product_code`,
    `${Number(t.amount_min)} AS product_min_amount`,
    `${Number(t.amount_max)} AS product_max_amount`,
    `${Number(t.tenure_min_days)} AS product_min_tenure_days`,
    `${Number(t.tenure_max_days)} AS product_max_tenure_days`,
    `${Number(t.roi_min_daily)} AS min_interest_rate_daily`,
    `${Number(t.roi_max_daily)} AS max_interest_rate_daily`,
    `${Number(t.roi_pct_daily)} AS default_interest_rate_daily`,
    `${Number(t.roi_pct_daily)} AS product_default_interest_rate_daily`,
    `${sqlString(t.repayment_type)} AS repayment_type`,
    'NULL AS product_ui_config',
    'NULL AS ui_config',
  ].join(',\n             ');
}

function getDefaultFees() {
  const terms = getLoanTerms();
  const feeBreakdown = {};
  for (const fee of (terms.fees || []).filter((f) => isActivatableFeeCode(f.fee_code))) {
    feeBreakdown[fee.fee_code] = parseFloat(fee.default_value);
  }
  return feeBreakdown;
}

function validateAndNormalizeFees(feeBreakdown = null) {
  const terms = getLoanTerms();
  const feeDefs = (terms.fees || []).filter((f) => isActivatableFeeCode(f.fee_code));
  const defaults = {};
  for (const fee of feeDefs) {
    defaults[fee.fee_code] = parseFloat(fee.default_value);
  }

  const incoming = feeBreakdown && typeof feeBreakdown === 'object' ? feeBreakdown : {};
  const normalized = { ...defaults };
  const errors = [];

  for (const [code, raw] of Object.entries(incoming)) {
    if (code.startsWith('_')) continue;
    const feeDef = feeDefs.find((f) => f.fee_code === code);
    if (!feeDef) {
      errors.push(`Unknown fee: ${code}`);
      continue;
    }
    const value =
      typeof raw === 'object' && raw !== null
        ? parseFloat(raw.value ?? raw.default_value ?? raw.fee_percent)
        : parseFloat(raw);
    if (Number.isNaN(value)) {
      errors.push(`Invalid value for ${feeDef.fee_name}`);
      continue;
    }
    const min = parseFloat(feeDef.min_value);
    const max = parseFloat(feeDef.max_value);
    if (value < min || value > max) {
      errors.push(`${feeDef.fee_name} must be between ${min}% and ${max}%`);
      continue;
    }
    normalized[code] = value;
  }

  for (const fee of feeDefs) {
    if (!fee.is_mandatory) continue;
    const value = normalized[fee.fee_code];
    const min = parseFloat(fee.min_value);
    const max = parseFloat(fee.max_value);
    if (value == null || Number.isNaN(value) || value < min || value > max) {
      errors.push(`${fee.fee_name} must be between ${min}% and ${max}%`);
    }
  }

  if (errors.length > 0) {
    throw new Error(errors.join('. '));
  }

  return { terms, fees: normalized, product: asLegacyProductShape(terms) };
}

function validateLoanParams(amount, tenureDays, interestRateDaily) {
  const terms = getLoanTerms();
  const errors = [];

  if (amount < terms.amount_min) {
    errors.push(`Amount must be at least ₹${terms.amount_min}`);
  }
  if (amount > terms.amount_max) {
    errors.push(`Amount cannot exceed ₹${terms.amount_max}`);
  }
  if (tenureDays < terms.tenure_min_days) {
    errors.push(`Tenure must be at least ${terms.tenure_min_days} days`);
  }
  if (tenureDays > terms.tenure_max_days) {
    errors.push(`Tenure cannot exceed ${terms.tenure_max_days} days`);
  }
  if (interestRateDaily < 0) {
    errors.push('Interest rate cannot be negative');
  }
  if (interestRateDaily > terms.roi_max_daily) {
    errors.push(`Interest rate cannot exceed ${terms.roi_max_daily}% daily`);
  }

  if (errors.length > 0) {
    throw new Error(errors.join('. '));
  }
  return true;
}

function calculateLoanDetails(principal, tenureDays, interestRateDaily, feeBreakdown = {}) {
  const terms = getLoanTerms();
  const start = indiaTodayISO();
  const repaymentDate = ensureNotSunday(addCalendarDays(start, Number(tenureDays) || 0));
  const effectiveTenure =
    calendarDaysBetween(start, repaymentDate) ?? (Number(tenureDays) || 0);

  const totalInterestPercent = interestRateDaily * effectiveTenure;
  const interestAmount = (principal * totalInterestPercent) / 100;
  const totalRepayment = principal + interestAmount;

  let totalFees = 0;
  const feeDetails = [];
  const FEE_DISPLAY_NAMES = {
    process_fee: 'Platform Fee',
    processing_fee: 'Platform Fee',
    platform_fee: 'Platform Fee',
    verification_charges: 'Verification Charges',
    convenience_charges: 'Convenience Charges',
  };

  for (const [feeCode, feeValue] of Object.entries(feeBreakdown)) {
    if (feeCode.startsWith('_')) continue;
    const n = Number(feeValue);
    if (!Number.isFinite(n)) continue;
    const feeAmount = (principal * n) / 100;
    totalFees += feeAmount;
    feeDetails.push({
      fee_code: feeCode,
      fee_name: FEE_DISPLAY_NAMES[feeCode] || feeCode,
      fee_percent: n,
      fee_amount: Math.round(feeAmount * 1000) / 1000,
    });
  }

  const gstOnFees = totalFees * ((Number(terms.gst_pct) || 18) / 100);
  const totalFeesWithGST = totalFees + gstOnFees;
  const disbursementAmount = principal - totalFeesWithGST;

  return {
    principal_amount: principal,
    tenure_days: effectiveTenure,
    interest_rate_daily: interestRateDaily,
    total_interest_percent: Math.round(totalInterestPercent * 1000) / 1000,
    interest_amount: Math.round(interestAmount * 1000) / 1000,
    total_repayment: Math.round(totalRepayment * 1000) / 1000,
    fee_breakdown: feeDetails,
    total_fees: Math.round(totalFees * 1000) / 1000,
    gst_on_fees: Math.round(gstOnFees * 1000) / 1000,
    total_deductions: Math.round(totalFeesWithGST * 1000) / 1000,
    disbursement_amount: Math.round(disbursementAmount * 1000) / 1000,
    repayment_date: repaymentDate,
  };
}

function catalogRetiredError(action = 'manage loan products') {
  const err = new Error(`Loan product catalog is retired; cannot ${action}. Edit fees and rates on the case CAM / offer.`);
  err.statusCode = 410;
  return err;
}

module.exports = {
  INERT_PRODUCT_ID,
  getLoanTerms,
  asLegacyProductShape,
  getDefaultFees,
  validateAndNormalizeFees,
  validateLoanParams,
  calculateLoanDetails,
  loanTermsSelectSql,
  sqlString,
  catalogRetiredError,
  isActivatableFeeCode,
};
