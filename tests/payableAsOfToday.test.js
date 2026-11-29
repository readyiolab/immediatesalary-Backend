const {
  computeEarlySettlementTillToday,
  computePayableAsOfToday,
  computeBalanceAfterPartPayments,
} = require('../modules/admin/services/account-360/earlySettlementUtils');

// Single-EMI loan: ₹30,000 at 1%/day, disbursed 29 Aug 2026, ₹39,600 due 30 Sep 2026
const loan = {
  principal: 30000,
  dailyRatePercent: 1,
  disbursedAt: '2026-08-29',
};
const emi = { amount: 39600, penalty_component: 0, due_date: '2026-09-30', status: 'pending' };

function payableOn(asOfDate, repayments = [emi]) {
  const early = computeEarlySettlementTillToday({ ...loan, asOfDate });
  return {
    early: early.earlySettlementAmount,
    payable: computePayableAsOfToday({
      earlySettlementAmount: early.earlySettlementAmount,
      repayments,
      asOfDate,
    }),
  };
}

describe('computePayableAsOfToday', () => {
  test('1 day overdue: EMI plus 2% late charge, matching collections', () => {
    const { early, payable } = payableOn('2026-10-01');
    expect(early).toBe(39900);
    expect(payable).toMatchObject({
      amount: 40392,
      lateCharge: 792,
      emiDue: 39600,
      basis: 'due_with_penalty',
    });
  });

  test('due today: EMI amount, no late charge yet', () => {
    const { payable } = payableOn('2026-09-30');
    expect(payable).toMatchObject({ amount: 39600, lateCharge: 0, basis: 'due_with_penalty' });
  });

  test('before due date: early settlement for days used', () => {
    const { early, payable } = payableOn('2026-09-20');
    expect(early).toBe(36600);
    expect(payable).toMatchObject({ amount: 36600, lateCharge: 0, basis: 'early_settlement' });
  });

  test('stored penalty wins when higher than live penalty', () => {
    const { payable } = payableOn('2026-10-01', [{ ...emi, penalty_component: 1000 }]);
    expect(payable.amount).toBe(40600);
    expect(payable.lateCharge).toBe(1000);
  });

  test('under_review EMI still counts; paid and future EMIs do not', () => {
    const { payable } = payableOn('2026-10-01', [
      { ...emi, status: 'under_review' },
      { ...emi, due_date: '2026-10-30' },
      { ...emi, due_date: '2026-09-01', status: 'paid' },
    ]);
    expect(payable).toMatchObject({ amount: 40392, emiDue: 39600 });
  });
});

describe('computeBalanceAfterPartPayments', () => {
  const flatEmi = {
    id: 1,
    amount: 18450,
    penalty_component: 738,
    due_date: '2026-10-02',
    status: 'pending',
  };

  test('part payment on or before the due date reduces every overdue day', () => {
    const balance = computeBalanceAfterPartPayments({
      repayments: [flatEmi],
      partPayments: [{ amount: 5000, payment_date: '2026-10-02', allocated_amount: 0 }],
      asOfDate: '2026-10-05',
    });
    expect(balance).toMatchObject({
      contractDue: 18450,
      partPaid: 5000,
      unpaidBeforeFine: 13450,
      lateCharge: 807,
      payable: 14257,
    });
    expect(balance.steps).toEqual([
      expect.objectContaining({ days: 3, balance: 13450, charge: 807 }),
    ]);
  });

  test('part payment midway keeps earlier overdue days on the higher balance', () => {
    const balance = computeBalanceAfterPartPayments({
      repayments: [flatEmi],
      partPayments: [{ amount: 5000, payment_date: '2026-10-04', allocated_amount: 0 }],
      asOfDate: '2026-10-05',
    });
    expect(balance.unpaidBeforeFine).toBe(13450);
    expect(balance.lateCharge).toBe(1007);
    expect(balance.payable).toBe(14457);
    expect(balance.steps).toEqual([
      expect.objectContaining({ days: 2, balance: 18450, charge: 738 }),
      expect.objectContaining({ days: 1, balance: 13450, charge: 269 }),
    ]);
  });

  test('no part payment still charges 2% of the full EMI', () => {
    const balance = computeBalanceAfterPartPayments({
      repayments: [flatEmi],
      partPayments: [],
      asOfDate: '2026-10-05',
    });
    expect(balance.lateCharge).toBe(1107);
    expect(balance.payable).toBe(19557);
    expect(balance.steps).toEqual([
      expect.objectContaining({ days: 3, balance: 18450, charge: 1107 }),
    ]);
  });

  test('a stored penalty does not put the fine back on the full EMI', () => {
    const payable = computePayableAsOfToday({
      repayments: [{ ...flatEmi, penalty_component: 5000 }],
      partPayments: [{ amount: 5000, payment_date: '2026-10-01', allocated_amount: 0 }],
      asOfDate: '2026-10-05',
    });
    expect(payable.lateCharge).toBe(807);
    expect(payable.amount).toBe(14257);
    expect(payable.basis).toBe('due_with_penalty');
  });

  test('an already allocated part payment is not subtracted again', () => {
    const balance = computeBalanceAfterPartPayments({
      repayments: [flatEmi],
      partPayments: [{ amount: 5000, payment_date: '2026-10-01', allocated_amount: 5000 }],
      asOfDate: '2026-10-05',
    });
    expect(balance.partPaid).toBe(0);
    expect(balance.lateCharge).toBe(1107);
  });

  test('before the due date, early settlement is reduced by the part payment', () => {
    const payable = computePayableAsOfToday({
      earlySettlementAmount: 36600,
      repayments: [{ amount: 39600, due_date: '2026-09-30', status: 'pending' }],
      partPayments: [{ amount: 1000, payment_date: '2026-09-10', allocated_amount: 0 }],
      asOfDate: '2026-09-20',
    });
    expect(payable).toMatchObject({ amount: 35600, lateCharge: 0, basis: 'early_settlement' });
  });
});
