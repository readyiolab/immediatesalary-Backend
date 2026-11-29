const { addCalendarDays, indiaTodayISO, ensureNotSunday, calendarDaysBetween } = require('../../../../utils/date/indiaCalendar');

function repaymentDateForTenure(tenureDays) {
  const start = indiaTodayISO();
  const date = ensureNotSunday(addCalendarDays(start, tenureDays));
  const syncedTenure = calendarDaysBetween(start, date) ?? tenureDays;
  return { selectedRepaymentDate: date, tenureDays: syncedTenure };
}

const MIN_AMOUNT = 1000;
const MAX_AMOUNT = 50000;
const MIN_TENURE = 7;
const MAX_TENURE = 45;

function httpError(statusCode, message, code) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code || null;
  return err;
}

const BUREAU_KNOCKOUT_CODES = new Set([
  'R_WRITE_OFF',
  'R_SEVERE_DELINQUENCY',
  'R_CIBIL_SCORE',
  'R_HIGH_ENQUIRIES',
  'R_BAND_E',
  'R_BAND_D',
  'R_INSUFFICIENT_CAPACITY',
]);

function termsFromDecision(decision, purpose, options = {}) {
  const outcome = String(decision?.outcome || '').toUpperCase();
  const codes = (decision?.reason_codes || []).map((row) => row.code).filter(Boolean);
  const isCleanRepeat = Boolean(options.cleanOnTimeRepeat || options.isRepeat);
  const previousLoan = options.previousLoan || null;

  if (outcome === 'DECLINE') {
    // Check if the decline was solely due to external bureau historical knockouts / scoring
    // while the customer has a clean on-time / prepaid repayment history with us
    const onlyBureauOrScoreKnockout =
      codes.length > 0 && codes.every((code) => BUREAU_KNOCKOUT_CODES.has(code));

    if (isCleanRepeat && (onlyBureauOrScoreKnockout || codes.length === 0)) {
      // Repeat customer with good internal repayment history:
      // Do not block repeat loan due to historical external bureau write-off / DPD / score.
      // Grant terms based on decision sanction_limit or ladder, or fallback to their prior loan amount.
      let amount = Math.round(Number(decision?.sanction_limit));
      if (!Number.isFinite(amount) || amount < MIN_AMOUNT) {
        amount = Math.round(Number(previousLoan?.principal_amount || previousLoan?.approved_amount || 5000));
      }
      amount = Math.min(MAX_AMOUNT, Math.max(MIN_AMOUNT, amount));

      let tenureDays = Math.round(Number(decision?.tenure_days));
      if (!Number.isFinite(tenureDays) || tenureDays < MIN_TENURE) {
        tenureDays = Math.round(Number(previousLoan?.tenure_days || 30));
      }
      tenureDays = Math.min(MAX_TENURE, Math.max(MIN_TENURE, tenureDays));

      const roi = Number(decision?.roi_per_day_pct);
      const feePct = Number(decision?.processing_fee_pct);
      const repay = repaymentDateForTenure(tenureDays);

      return {
        purpose: purpose || previousLoan?.purpose || 'personal',
        principalAmount: amount,
        tenureDays: repay.tenureDays,
        selectedRepaymentDate: repay.selectedRepaymentDate,
        roi: Number.isFinite(roi) && roi > 0 ? roi : 1,
        feePct: Number.isFinite(feePct) && feePct >= 0 ? feePct : 10,
        waivedReasons: codes,
      };
    }

    throw httpError(
      422,
      codes.length ? `Reloan was declined (${codes.join(', ')})` : 'Reloan was declined by the payday rules',
      'RELOAN_DECLINED'
    );
  }

  let amount = Math.round(Number(decision?.sanction_limit));
  const rawTenure = Number(decision?.tenure_days);
  if (!Number.isFinite(amount) || amount < MIN_AMOUNT || amount > MAX_AMOUNT) {
    if (isCleanRepeat && previousLoan?.principal_amount) {
      amount = Math.min(MAX_AMOUNT, Math.max(MIN_AMOUNT, Math.round(Number(previousLoan.principal_amount))));
    } else {
      throw httpError(422, 'Payday rules did not produce a loan amount for this reloan', 'RELOAN_NO_AMOUNT');
    }
  }
  let tenureDays = Math.round(rawTenure);
  if (!Number.isFinite(tenureDays) || tenureDays < MIN_TENURE) {
    if (isCleanRepeat && previousLoan?.tenure_days) {
      tenureDays = Math.round(Number(previousLoan.tenure_days));
    } else {
      throw httpError(422, 'Payday rules did not produce a tenure from the salary date', 'RELOAN_NO_TENURE');
    }
  }
  tenureDays = Math.min(MAX_TENURE, Math.max(MIN_TENURE, tenureDays));
  const roi = Number(decision.roi_per_day_pct);
  const feePct = Number(decision.processing_fee_pct);
  const repay = repaymentDateForTenure(tenureDays);
  return {
    purpose: purpose || 'personal',
    principalAmount: amount,
    tenureDays: repay.tenureDays,
    selectedRepaymentDate: repay.selectedRepaymentDate,
    roi: Number.isFinite(roi) && roi > 0 ? roi : 1,
    feePct: Number.isFinite(feePct) && feePct >= 0 ? feePct : 10,
  };
}

module.exports = {
  termsFromDecision,
  MIN_AMOUNT,
  MAX_AMOUNT,
  MIN_TENURE,
  MAX_TENURE,
};
