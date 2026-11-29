/**
 * Mandate authorization ceiling = 3× regular EMI (collection cap, not debit size).
 */

const {
  resolveRegularRepaymentAmount,
  resolveMandateMaxAmount,
} = require('../utils/mandate/mandateAmount');
const { MANDATE_AMOUNT_MULTIPLIER } = require('../config/constants');

describe('resolveRegularRepaymentAmount / resolveMandateMaxAmount', () => {
  test('multiplier default is 3', () => {
    expect(MANDATE_AMOUNT_MULTIPLIER).toBe(3);
  });

  test('prefers first scheduled repayment amount over bullet total', () => {
    const app = { total_repayment_amount: 12000, approved_amount: 10000 };
    expect(resolveRegularRepaymentAmount(app, { amount: 4000 })).toBe(4000);
    expect(resolveMandateMaxAmount(app, { amount: 4000 })).toBe(12000);
  });

  test('falls back to total_repayment_amount for bullet loans', () => {
    const app = { total_repayment_amount: 11500, approved_amount: 10000 };
    expect(resolveRegularRepaymentAmount(app)).toBe(11500);
    expect(resolveMandateMaxAmount(app)).toBe(34500);
  });

  test('falls back to approved_amount when repayment totals missing', () => {
    const app = { approved_amount: 8000 };
    expect(resolveRegularRepaymentAmount(app)).toBe(8000);
    expect(resolveMandateMaxAmount(app)).toBe(24000);
  });

  test('ceils fractional EMI × multiplier and enforces min 1', () => {
    expect(resolveMandateMaxAmount({ total_repayment_amount: 333.34 })).toBe(1001);
    expect(resolveMandateMaxAmount({})).toBe(1);
  });
});
