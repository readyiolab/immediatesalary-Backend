const FEE_PERCENT_KEYS = new Set([
  'process_fee',
  'processing_fee',
  'platform_fee',
  'verification_charges',
  'kyc_fee',
  'kyc_verification_fee',
  'convenience_charges',
  'onboarding_fee',
  'on_boarding_fee',
  'other_charges',
]);

const FLAT_FEE_MAP = [
  { code: 'process_fee', keys: ['processingFee', 'processing_fee', 'process_fee'] },
  { code: 'platform_fee', keys: ['platformFee', 'platform_fee'] },
  {
    code: 'verification_charges',
    keys: ['kycVerificationFee', 'verificationCharges', 'verification_charges', 'kyc_fee', 'kyc_verification_fee'],
  },
  {
    code: 'convenience_charges',
    keys: ['convenienceCharges', 'onBoardingFee', 'onboarding_fee', 'on_boarding_fee', 'convenience_charges'],
  },
];

function parseFeeBreakdown(raw) {
  if (!raw) return {};
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function normalizeFeeItem(f, principal = 0) {
  const fee_code = f.fee_code || f.code || null;
  const fee_percent = Number(f.fee_percent ?? f.percent ?? 0);
  let fee_amount = Number(f.fee_amount ?? f.amount ?? 0);
  if (!fee_amount && fee_percent && principal) {
    fee_amount = Math.round(((principal * fee_percent) / 100) * 1000) / 1000;
  }
  const defaultNames = {
    process_fee: 'Platform Fee',
    processing_fee: 'Platform Fee',
  };
  return {
    fee_code,
    fee_name: f.fee_name || defaultNames[fee_code] || fee_code || 'Fee',
    fee_percent,
    fee_amount,
  };
}

/**
 * Resolve fee line items from any stored fee_breakdown JSON shape.
 */
function extractFeeLineItems(parsed, principal = 0) {
  if (!parsed || typeof parsed !== 'object') return [];
  if (Array.isArray(parsed)) {
    return parsed.map((f) => normalizeFeeItem(f, principal));
  }

  const calc = parsed._calculated || {};
  const rawArray =
    (Array.isArray(calc.fee_details) && calc.fee_details.length && calc.fee_details) ||
    (Array.isArray(calc.fee_breakdown) && calc.fee_breakdown.length && calc.fee_breakdown) ||
    (Array.isArray(parsed.fee_details) && parsed.fee_details.length && parsed.fee_details) ||
    (Array.isArray(parsed.fee_breakdown) && parsed.fee_breakdown.length && parsed.fee_breakdown) ||
    null;

  if (rawArray?.length) {
    return rawArray.map((f) => normalizeFeeItem(f, principal));
  }

  const flatItems = [];
  for (const { code, keys } of FLAT_FEE_MAP) {
    for (const key of keys) {
      const val = parsed[key];
      if (val != null && Number(val) > 0) {
        flatItems.push(
          normalizeFeeItem({ fee_code: code, fee_amount: Number(val), fee_percent: 0 }, principal)
        );
        break;
      }
    }
  }
  if (flatItems.length) return flatItems;

  const percentItems = [];
  for (const [code, val] of Object.entries(parsed)) {
    if (code.startsWith('_')) continue;
    if (typeof val === 'object') continue;
    if (!FEE_PERCENT_KEYS.has(code)) continue;
    const pct = Number(val);
    if (Number.isNaN(pct)) continue;
    percentItems.push(
      normalizeFeeItem(
        { fee_code: code, fee_percent: pct, fee_amount: (principal * pct) / 100 },
        principal
      )
    );
  }
  return percentItems;
}

function getFeeAmountFromItems(items, codes) {
  const codeList = Array.isArray(codes) ? codes : [codes];
  return items
    .filter((f) => f.fee_code && codeList.includes(f.fee_code))
    .reduce((sum, f) => sum + Number(f.fee_amount || 0), 0);
}

/** Customer-safe fee summary with full _calculated block for KFS rendering. */
function sanitizeCustomerFeeBreakdown(raw, principal = 0, applicationOverrides = {}) {
  const parsed = parseFeeBreakdown(raw);
  const calc = parsed._calculated || {};
  const feeDetails = extractFeeLineItems(parsed, principal).map(
    ({ fee_code, fee_name, fee_percent, fee_amount }) => ({
      fee_code,
      fee_name,
      fee_percent,
      fee_amount,
    })
  );

  const summedFees = feeDetails.reduce((s, f) => s + Number(f.fee_amount || 0), 0);
  const totalFees = Number(
    calc.total_fees ?? parsed.totalFees ?? parsed.total_fees ?? summedFees ?? 0
  );
  const gstOnFees = Number(
    calc.gst_on_fees ?? parsed.gst ?? parsed.gstOnFees ?? parsed.gst_on_fees ?? 0
  );
  const totalDeductions = Number(
    calc.total_deductions ??
      parsed.totalDeductible ??
      parsed.total_deductions ??
      parsed.totalDeductions ??
      applicationOverrides.total_deductions ??
      0
  );
  const netDisbursement = Number(
    calc.disbursement_amount ??
      parsed.netDisbursedAmount ??
      parsed.disbursement_amount ??
      applicationOverrides.disbursement_amount ??
      (principal && totalDeductions ? principal - totalDeductions : 0)
  );

  const calculated = {
    fee_details: feeDetails,
    fee_breakdown: feeDetails,
    total_fees: totalFees || summedFees,
    gst_on_fees: gstOnFees || (totalFees ? Math.round(totalFees * 0.18 * 1000) / 1000 : 0),
    total_deductions: totalDeductions,
    disbursement_amount: netDisbursement,
  };

  if (calc.interest_amount != null) calculated.interest_amount = Number(calc.interest_amount);
  else if (applicationOverrides.total_repayment_amount && principal) {
    calculated.interest_amount =
      Number(applicationOverrides.total_repayment_amount) - principal;
  }
  if (calc.total_repayment != null) calculated.total_repayment = Number(calc.total_repayment);
  else if (applicationOverrides.total_repayment_amount) {
    calculated.total_repayment = Number(applicationOverrides.total_repayment_amount);
  }
  if (calc.product_name) calculated.product_name = calc.product_name;

  return {
    fee_details: feeDetails,
    totalFees: calculated.total_fees,
    gstOnFees: calculated.gst_on_fees,
    totalDeductions: calculated.total_deductions,
    netDisbursement: calculated.disbursement_amount,
    _calculated: calculated,
  };
}

module.exports = {
  parseFeeBreakdown,
  extractFeeLineItems,
  getFeeAmountFromItems,
  sanitizeCustomerFeeBreakdown,
};
