const { computeLoanBookRow } = require('../modules/mis/services/loanBookCalculation');
const {
  classifyLoanPayments,
  applyPaymentValidation,
  referenceCountsOf,
  aggregateReceipts,
  timingVsDue,
  daysVsDue,
  summarizePayments,
} = require('../modules/mis/services/paymentCalculation');
const { PAYMENT_DATA_CHECK_CODES } = require('../modules/mis/config/loanBookConstants');

function loan(overrides = {}) {
  return computeLoanBookRow({
    loanId: 11,
    userId: 1,
    cmId: 'CM1',
    loanAccount: 'LAN000011',
    cmName: 'MANIKANDAN SELVARAJ',
    panNo: 'ABCDE1234F',
    loanSanctioned: 30000,
    disbursalDate: '2026-08-07',
    netDisbAmount: 27000,
    roiPercentPerDay: 1,
    repaymentAmountDue: 36600,
    tenureDays: 30,
    repaymentDueDate: '2026-09-06',
    storedLoanCycle: 1,
    systemStatus: 'closed',
    closedAt: '2026-09-04',
    totalReceived: 36000,
    lastPaymentDate: '2026-09-04',
    receivedOnOrBeforeDue: 36000,
    receivedAfterDue: 0,
    hasPrepayment: 1,
    lanCount: 1,
    ...overrides,
  }, overrides.asOn || '2026-09-30');
}

function line(overrides = {}) {
  return {
    ledgerId: 1,
    loanId: 11,
    amount: 36000,
    paymentDate: '2026-09-04',
    dueDate: '2026-09-06',
    loanAccount: 'LAN000011',
    customerName: 'MANIKANDAN SELVARAJ',
    isValid: 1,
    dateFromSource: 1,
    unmapped: 0,
    referenceNo: '615002000001',
    ...overrides,
  };
}

function classified(row, lines) {
  const result = classifyLoanPayments(row, lines);
  const all = [...result.payments, ...result.excluded];
  return {
    payments: applyPaymentValidation(result.payments, referenceCountsOf(all)),
    excluded: applyPaymentValidation(result.excluded, referenceCountsOf(all)),
  };
}

describe('payment classification', () => {
  test('LAN000011 closes on 36,000 with a 600 rebate, two days early', () => {
    const { payments } = classified(loan(), [line()]);
    expect(payments).toHaveLength(1);
    expect(payments[0]).toMatchObject({
      paymentType: 'Closure',
      amountReceived: 36000,
      timingVsDue: 'Before due date',
      daysVsDue: -2,
      paymentMonth: '2026-09',
      dataCheck: 'OK',
    });
    expect(payments[0].remarks).toMatch(/Rs 600 interest rebate/);
    expect(payments[0].amountReceived).not.toBe(36600);
  });

  test('only the receipt that covers the due with the rebate is Closure', () => {
    const row = loan({ totalReceived: 36000, lastPaymentDate: '2026-09-05', hasPrepayment: 0, closedAt: '2026-09-05' });
    const { payments } = classified(row, [
      line({ ledgerId: 1, amount: 10000, paymentDate: '2026-09-01', referenceNo: '' }),
      line({ ledgerId: 2, amount: 12000, paymentDate: '2026-09-03', referenceNo: '' }),
      line({ ledgerId: 3, amount: 14000, paymentDate: '2026-09-05', referenceNo: '' }),
    ]);
    expect(payments.map((p) => p.paymentType)).toEqual(['Part Payment', 'Part Payment', 'Closure']);
    expect(payments[2].remarks).toMatch(/600/);
    expect(summarizePayments(payments).totalAmountReceived).toBe(36000);
  });

  test('open loan paid after the due date stays a part payment', () => {
    const row = loan({
      loanAccount: 'IR202609030001',
      repaymentAmountDue: 36600,
      repaymentDueDate: '2026-09-05',
      systemStatus: 'disbursed',
      closedAt: null,
      totalReceived: 12000,
      lastPaymentDate: '2026-09-06',
      receivedOnOrBeforeDue: 0,
      receivedAfterDue: 12000,
      hasPrepayment: 0,
    });
    const { payments } = classified(row, [
      line({ amount: 12000, paymentDate: '2026-09-06', dueDate: '2026-09-05', loanAccount: 'IR202609030001' }),
    ]);
    expect(payments[0]).toMatchObject({ paymentType: 'Part Payment', timingVsDue: 'After due date', daysVsDue: 1 });
  });

  test('payment on the due date that clears the loan is Closure with zero days', () => {
    const row = loan({
      loanAccount: 'IR202609030002',
      repaymentAmountDue: 12800,
      repaymentDueDate: '2026-09-05',
      totalReceived: 12800,
      lastPaymentDate: '2026-09-05',
      receivedOnOrBeforeDue: 12800,
      closedAt: '2026-09-05',
      hasPrepayment: 0,
    });
    const { payments } = classified(row, [
      line({ amount: 12800, paymentDate: '2026-09-05', dueDate: '2026-09-05', loanAccount: 'IR202609030002' }),
    ]);
    expect(payments[0]).toMatchObject({ paymentType: 'Closure', timingVsDue: 'On due date', daysVsDue: 0, dataCheck: 'OK' });
  });

  test('a receipt after the closing receipt is flagged and does not change the amount', () => {
    const row = loan({ totalReceived: 37000, receivedOnOrBeforeDue: 37000, lastPaymentDate: '2026-09-05', hasPrepayment: 0 });
    const { payments } = classified(row, [
      line({ ledgerId: 1, amount: 36600, paymentDate: '2026-09-04' }),
      line({ ledgerId: 2, amount: 400, paymentDate: '2026-09-05', referenceNo: '' }),
    ]);
    expect(payments.map((p) => p.paymentType)).toEqual(['Closure', 'Part Payment']);
    expect(payments[1].dataCheckErrors.map((e) => e.code)).toContain('PAYMENT_AFTER_CLOSURE');
    expect(payments[1].amountReceived).toBe(400);
  });

  test('reversed and rejected receipts are excluded from totals', () => {
    const lines = [
      line({ ledgerId: 1, amount: 36000, referenceNo: '' }),
      line({ ledgerId: 2, amount: 5000, isValid: 0, sourceStatus: 'reversed', paymentDate: '2026-09-02', referenceNo: '' }),
      line({ ledgerId: 3, amount: 4000, isValid: 0, sourceStatus: 'rejected', paymentDate: '2026-09-03', referenceNo: '' }),
    ];
    expect(aggregateReceipts(lines, '2026-09-06').totalReceived).toBe(36000);
    const { payments, excluded } = classified(loan(), lines);
    expect(payments).toHaveLength(1);
    expect(excluded.map((p) => p.dataCheckErrors[0].code)).toEqual(['INVALID_PAYMENT_STATUS', 'INVALID_PAYMENT_STATUS']);
  });

  test('duplicate UTR is flagged, a blank UTR is allowed', () => {
    const row = loan({ totalReceived: 36000 });
    const { payments } = classified(row, [
      line({ ledgerId: 1, amount: 10000, referenceNo: 'UTR1', paymentDate: '2026-09-01' }),
      line({ ledgerId: 2, amount: 26000, referenceNo: 'UTR1', paymentDate: '2026-09-04' }),
      line({ ledgerId: 3, amount: 0, referenceNo: '', paymentDate: '2026-09-04' }),
    ]);
    const flagged = payments.filter((p) => p.utrRefNo === 'UTR1');
    expect(flagged).toHaveLength(2);
    expect(flagged.every((p) => p.dataCheckErrors.some((e) => e.code === 'DUPLICATE_REFERENCE'))).toBe(true);
  });

  test('timing and day distance', () => {
    expect(timingVsDue('2026-09-04', '2026-09-06')).toBe('Before due date');
    expect(timingVsDue('2026-09-06', '2026-09-06')).toBe('On due date');
    expect(timingVsDue('2026-09-07', '2026-09-06')).toBe('After due date');
    expect(daysVsDue('2026-09-04', '2026-09-06')).toBe(-2);
    expect(daysVsDue('2026-09-06', '2026-09-06')).toBe(0);
    expect(daysVsDue('2026-09-07', '2026-09-06')).toBe(1);
    expect(daysVsDue(null, '2026-09-06')).toBeNull();
  });

  test('every payment validation code is defined', () => {
    expect(Object.keys(PAYMENT_DATA_CHECK_CODES)).toEqual([
      'MISSING_LOAN_ACCOUNT',
      'INVALID_LOAN',
      'MISSING_PAYMENT_DATE',
      'INVALID_PAYMENT_DATE',
      'MISSING_AMOUNT',
      'NON_POSITIVE_AMOUNT',
      'DUPLICATE_REFERENCE',
      'PAYMENT_AFTER_CLOSURE',
      'INVALID_PAYMENT_STATUS',
    ]);
  });
});
