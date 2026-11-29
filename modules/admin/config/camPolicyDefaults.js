/**
 * CAM policy defaults — overridable via CAM_POLICY_JSON env (JSON string).
 * Do not put borrower example amounts here.
 */

const CAM_POLICY_DEFAULTS = {
  config_version: 'cam-policy-v1',

  eligible_foir_pct: 80,
  /** Loan amount bounds (₹). Staff override per case on CAM. */
  amount_min: 2000,
  amount_max: 50000,
  /** @deprecated alias — prefer amount_max */
  product_max_fallback: 50000,
  tenure_min_days: 5,
  tenure_max_days: 45,
  risk_max: null,

  /** Display scheme label for docs / MIS (not a product catalog). */
  scheme_code: 'SALARY_ADVANCE',
  scheme_name: 'Salary Advance Loan',
  repayment_type: 'one_time',

  appraisal_method: 'max', // max (highest of 3) | min | avg | median | declared | bank_validated
  next_pay_method: 'last_plus_avg_interval', // last_plus_avg_interval | modal_day

  /** Variance % of average: below low_max → LOW; below medium_max → MEDIUM; else HIGH */
  salary_variance_thresholds: {
    low_max_pct: 20,
    medium_max_pct: 40,
  },

  /**
   * Salary-on-time: based on max gap days vs expected interval (~30).
   * delay days above expected: low_max → HIGH (on-time), medium_max → MEDIUM, else LOW
   */
  salary_on_time_thresholds: {
    expected_interval_days: 30,
    high_max_extra_days: 3,
    medium_max_extra_days: 7,
  },

  gst_pct: 18,
  admin_fee_pct_fallback: 10,
  roi_pct: 1,
  roi_min_daily: 0.5,
  roi_max_daily: 2,
  roi_frequency: 'daily', // daily | monthly | annual
  penal_roi_pct: 2,
  penal_roi_frequency: 'daily',

  rounding: {
    money: 'nearest_rupee',
    foir_pct_decimals: 2,
  },

  risk_scorecard: {
    weights: {
      bureau: 25,
      salary_variance: 20,
      salary_on_time: 15,
      payday_running: 15,
      delay_30d: 15,
      foir: 10,
    },
    /** Points added when condition is bad (higher score = worse risk) */
    bureau: { low_score_below: 650, points: 25, missing_points: 10 },
    salary_variance: { HIGH: 20, MEDIUM: 10, LOW: 0 },
    salary_on_time: { LOW: 15, MEDIUM: 8, HIGH: 0 },
    payday_running_yes: 15,
    delay_30d_yes: 15,
    foir_over_eligible_points: 10,
    profile_thresholds: {
      low_max: 25,
      medium_max: 50,
    },
  },

  decision: {
    /** REJECT if FOIR income is 0 */
    reject_zero_foir_income: true,
    /** REFER if final FOIR > eligible FOIR */
    refer_if_final_foir_over_eligible: true,
    /** REJECT if risk HIGH and final FOIR > eligible */
    reject_high_risk_over_foir: true,
    /** REFER if recommended < applied by more than this % of applied (cap hit) — informational only */
  },
};

function deepMerge(base, overlay) {
  if (!overlay || typeof overlay !== 'object') return { ...base };
  const out = { ...base };
  Object.keys(overlay).forEach((k) => {
    if (
      overlay[k] &&
      typeof overlay[k] === 'object' &&
      !Array.isArray(overlay[k]) &&
      base[k] &&
      typeof base[k] === 'object' &&
      !Array.isArray(base[k])
    ) {
      out[k] = deepMerge(base[k], overlay[k]);
    } else if (overlay[k] !== undefined) {
      out[k] = overlay[k];
    }
  });
  return out;
}

function loadEnvOverlay() {
  const raw = process.env.CAM_POLICY_JSON;
  if (!raw || !String(raw).trim()) return null;
  try {
    return JSON.parse(raw);
  } catch (e) {
    console.warn('[CAM Policy] Invalid CAM_POLICY_JSON:', e.message);
    return null;
  }
}

function getCamPolicyDefaults() {
  return deepMerge(CAM_POLICY_DEFAULTS, loadEnvOverlay() || {});
}

function sumActiveFeePct(fees) {
  if (!fees || typeof fees !== 'object') return null;

  const FEE_RATE_KEYS = new Set([
    'process_fee',
    'processing_fee',
    'processing_fee_pct',
    'processing_fee_percent',
    'admin_fee',
    'admin_fee_pct',
    'platform_fee',
    'verification_charges',
    'convenience_charges',
    'onboarding_fee',
    'documentation_fee',
    'documentation_charges',
  ]);
  const FEE_AMOUNT_KEYS = new Set([
    'processingFee',
    'processing_fee_amount',
    'gst',
    'gstAmount',
    'gst_amount',
    'totalFees',
    'total_fees',
    'totalDeductible',
    'total_deductible',
    'netDisbursedAmount',
    'net_disbursed_amount',
    'totalInterest',
    'total_interest',
    'totalRepayable',
    'total_repayable',
    'tenorDays',
    'tenor_days',
    'principal',
    'principalAmount',
    'approvedAmount',
  ]);

  const isPlausibleFeePct = (n) => Number.isFinite(n) && n > 0 && n <= 100;
  const pctFromFeeEntry = (entry) => {
    if (entry == null || entry === '') return null;
    if (typeof entry === 'object') {
      const n = Number(entry.default_value ?? entry.fee_percent ?? entry.percent ?? entry.rate ?? entry.value);
      return isPlausibleFeePct(n) ? n : null;
    }
    const n = Number(entry);
    return isPlausibleFeePct(n) ? n : null;
  };
  const sumFeePctArray = (list) => {
    const sum = (Array.isArray(list) ? list : []).reduce((acc, f) => {
      const pct = pctFromFeeEntry(f);
      return acc + (pct != null ? pct : 0);
    }, 0);
    return sum > 0 ? sum : null;
  };

  const nestedArray =
    (Array.isArray(fees._calculated?.fee_breakdown) && fees._calculated.fee_breakdown) ||
    (Array.isArray(fees.fee_breakdown) && fees.fee_breakdown) ||
    (Array.isArray(fees.fee_details) && fees.fee_details) ||
    null;
  if (nestedArray) return sumFeePctArray(nestedArray);
  if (Array.isArray(fees)) return sumFeePctArray(fees);

  let sum = 0;
  let hasValid = false;
  for (const [k, v] of Object.entries(fees)) {
    if (k.startsWith('_')) continue;
    if (FEE_AMOUNT_KEYS.has(k)) continue;
    if (/^(processingFee|totalFees|netDisbursed|totalRepay|tenorDays)/i.test(k)) continue;
    if (/Amount$|Days$|Repayable$|Deductible$|Interest$/i.test(k) && !FEE_RATE_KEYS.has(k)) {
      continue;
    }

    const looksLikeRateKey =
      FEE_RATE_KEYS.has(k) ||
      /_pct$/i.test(k) ||
      /_percent$/i.test(k) ||
      (/_fee$/i.test(k) && !/_fee_amount$/i.test(k)) ||
      /_charges$/i.test(k);

    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const pct = pctFromFeeEntry(v);
      if (pct != null) {
        sum += pct;
        hasValid = true;
      }
      continue;
    }

    if (!looksLikeRateKey) continue;
    const pct = pctFromFeeEntry(v);
    if (pct != null) {
      sum += pct;
      hasValid = true;
    }
  }
  return hasValid ? sum : null;
}

/**
 * Resolve effective CAM policy for an application.
 * CAM particulars win; fees/ROI/limits fall back to CAM_POLICY_DEFAULTS (no product catalog).
 * @param {object} opts
 * @param {object} [opts.fees] - fee_breakdown overlay
 * @param {number|null} [opts.customerMax]
 * @param {object} [opts.particulars] - CM overrides for fee/roi/foir drivers
 * @param {object} [opts.product] - ignored (legacy); use amount_max on defaults
 */
function resolveCamPolicy(opts = {}) {
  const base = getCamPolicyDefaults();
  const fees = opts.fees || {};
  const particulars = opts.particulars || {};
  const legacyProduct = opts.product || {};

  const processFee =
    fees.process_fee ??
    fees.processing_fee ??
    fees.admin_fee ??
    null;

  const totalFeesPct = sumActiveFeePct(fees);

  const legacyMax = Number(legacyProduct.max_amount);
  const amountMax =
    (Number.isFinite(legacyMax) && legacyMax > 0 ? legacyMax : null) ??
    Number(base.amount_max) ??
    Number(base.product_max_fallback) ??
    50000;
  const customerMax = opts.customerMax != null ? Number(opts.customerMax) : null;

  const adminFromParticulars = numOrNull(particulars.admin_fee_pct);
  const gstFromParticulars = numOrNull(particulars.gst_pct);
  const roiFromParticulars = numOrNull(particulars.roi_pct);
  const penalFromParticulars = numOrNull(particulars.penal_roi);
  const foirFromParticulars = numOrNull(particulars.eligible_foir_pct);

  const schemeName =
    particulars.scheme ||
    base.scheme_name ||
    legacyProduct.product_name ||
    legacyProduct.name ||
    null;

  return {
    ...base,
    amount_min: Number(base.amount_min) || 2000,
    amount_max: amountMax,
    /** Kept for CAM engine / UW policy consumers */
    product_max: amountMax,
    customer_max: Number.isFinite(customerMax) && customerMax > 0 ? customerMax : null,
    risk_max: base.risk_max != null ? Number(base.risk_max) : null,
    admin_fee_pct:
      adminFromParticulars ??
      totalFeesPct ??
      (processFee != null ? Number(processFee) : null) ??
      base.admin_fee_pct_fallback,
    gst_pct: gstFromParticulars ?? base.gst_pct,
    roi_pct: roiFromParticulars ?? base.roi_pct,
    penal_roi_pct: penalFromParticulars ?? base.penal_roi_pct,
    eligible_foir_pct: foirFromParticulars ?? base.eligible_foir_pct,
    product_name: schemeName,
    scheme_name: schemeName,
    product_id: null,
    fees,
  };
}

function numOrNull(v) {
  if (v === '' || v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

module.exports = {
  CAM_POLICY_DEFAULTS,
  getCamPolicyDefaults,
  resolveCamPolicy,
  sumActiveFeePct,
  deepMerge,
};
