const { toDecimalString, roundPaise } = require('../money');

function runPricing(policy, limitPaise) {
  if (!policy) {
    return { roiPerDayPct: null, processingFeePct: null, processingFeeAmt: null };
  }
  const feePct = Number(policy.processing_fee_pct);
  let feeAmt = null;
  if (limitPaise != null && Number.isFinite(feePct)) {
    const hundredths = Math.round(feePct * 100);
    feeAmt = toDecimalString(roundPaise((limitPaise * hundredths) / 10000));
  }
  return {
    roiPerDayPct: policy.daily_interest_pct,
    processingFeePct: policy.processing_fee_pct,
    processingFeeAmt: feeAmt,
    limitDecimal: toDecimalString(limitPaise),
  };
}

module.exports = { runPricing };
