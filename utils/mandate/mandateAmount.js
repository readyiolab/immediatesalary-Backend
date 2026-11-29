/**
 * eNACH authorization ceiling helpers.
 * Mandate max is a collection authorization ceiling — not the EMI debit size.
 */

const { MANDATE_AMOUNT_MULTIPLIER } = require('../../config/constants');

/**
 * Resolve the customer's regular repayment (EMI / bullet installment) amount.
 * Prefer first scheduled repayment row when available.
 *
 * @param {object} application
 * @param {{ amount?: number|string }|null} [firstRepayment]
 * @returns {number}
 */
function resolveRegularRepaymentAmount(application, firstRepayment = null) {
  const fromRepayment = parseFloat(firstRepayment?.amount);
  if (Number.isFinite(fromRepayment) && fromRepayment > 0) {
    return fromRepayment;
  }
  const fromTotal = parseFloat(application?.total_repayment_amount);
  if (Number.isFinite(fromTotal) && fromTotal > 0) {
    return fromTotal;
  }
  const fromApproved = parseFloat(application?.approved_amount);
  if (Number.isFinite(fromApproved) && fromApproved > 0) {
    return fromApproved;
  }
  return 0;
}

/**
 * Mandate authorization ceiling = regular repayment × multiplier (default 3).
 * @param {object} application
 * @param {{ amount?: number|string }|null} [firstRepayment]
 * @param {number} [multiplier]
 * @returns {number}
 */
function resolveMandateMaxAmount(application, firstRepayment = null, multiplier = MANDATE_AMOUNT_MULTIPLIER) {
  const regular = resolveRegularRepaymentAmount(application, firstRepayment);
  const mult = Math.max(1, Number(multiplier) || MANDATE_AMOUNT_MULTIPLIER);
  return Math.max(1, Math.ceil(regular * mult));
}

module.exports = {
  resolveRegularRepaymentAmount,
  resolveMandateMaxAmount,
};
