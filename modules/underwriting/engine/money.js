/** Integer paise arithmetic. Round only through toDecimalString; caps floor. */

function toPaise(amount) {
  if (amount == null || amount === '') return null;
  const n = Number(amount);
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 100);
}

function toDecimalString(paise) {
  if (paise == null || !Number.isFinite(paise)) return null;
  const neg = paise < 0;
  const abs = Math.abs(Math.trunc(paise));
  return `${neg ? '-' : ''}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

function floorToStep(paise, stepPaise) {
  if (paise == null) return null;
  const step = Math.trunc(stepPaise);
  if (!step || step <= 0) return Math.trunc(paise);
  return Math.floor(Math.trunc(paise) / step) * step;
}

/** Floor of paise * fraction (0.40 = 40%). */
function applyFraction(paise, fraction) {
  if (paise == null || fraction == null || !Number.isFinite(Number(fraction))) return null;
  const millionths = Math.round(Number(fraction) * 1000000);
  return Math.floor((Math.trunc(paise) * millionths) / 1000000);
}

/**
 * Largest principal whose principal + fee stays within pct * NMI.
 * feePercent is 10 for 10%.
 */
function capSalaryPct(nmiPaise, pctFraction, feePercent, feeInBurden) {
  const burden = applyFraction(nmiPaise, pctFraction);
  if (burden == null) return null;
  if (!feeInBurden) return burden;
  const denom = 1000000 + Math.round(Number(feePercent) * 10000);
  if (denom <= 0) return null;
  return Math.floor((burden * 1000000) / denom);
}

function roundPaise(paise) {
  if (paise == null) return null;
  return Math.round(paise);
}

module.exports = {
  toPaise,
  toDecimalString,
  floorToStep,
  applyFraction,
  capSalaryPct,
  roundPaise,
};
