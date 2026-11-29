/**
 * Unit coverage for the Payments Ledger Check fixes (duplicate UTR / orphan residual).
 * Avoids requiring collectionPunchService (puppeteer) — classification-only.
 */
const { computeLoanBookRow } = require('../modules/mis/services/loanBookCalculation');
const {
  classifyLoanPayments,
  applyPaymentValidation,
  referenceCountsOf,
  aggregateReceipts,
} = require('../modules/mis/services/paymentCalculation');

function normalizeUtr(value) {
  return String(value || '')
    .replace(/\s+/g, '')
    .toUpperCase();
}

function line(overrides = {}) {
  return {
    ledgerId: 1,
    loanId: 1,
    loanAccount: 'IR000019',
    customerName: 'Madhusudan Tiwari',
    cmId: 'CUS1',
    dueDate: '2026-11-26',
    paymentDate: '2026-11-26',
    amount: 16458,
    referenceNo: '6330 4949 68',
    paymentMode: 'BANK_TRANSFER',
    transactionId: 'COLL-PUNCH-1-1',
    entryType: 'REPAYMENT',
    sourceType: 'punch',
    sourceId: 1,
    sourceStatus: 'approved',
    sourceRemarks: 'Closed',
    collectionType: 'full_payment',
    unmapped: 0,
    dateFromSource: 1,
    isValid: 1,
    ...overrides,
  };
}

describe('payments ledger check corrections', () => {
  test('normalizeUtr collapses spaces for duplicate matching', () => {
    expect(normalizeUtr('6330 4949 68')).toBe('6330494968');
    expect(normalizeUtr('6330494968')).toBe('6330494968');
  });

  test('duplicate Madhusudan UTR flags both rows until one is reversed', () => {
    const lines = [
      line({ ledgerId: 1, transactionId: 'COLL-PUNCH-1-1' }),
      line({ ledgerId: 2, transactionId: 'COLL-PART-2-1', sourceId: 2 }),
    ];
    const raw = {
      loanId: 1,
      loanAccount: 'IR000019',
      cmName: 'Madhusudan Tiwari',
      repaymentAmountDue: 16458,
      repaymentDueDate: '2026-11-26',
      disbursalDate: '2026-10-27',
      systemStatus: 'closed',
      closedAt: '2026-11-26',
      totalReceived: 32916,
      lastPaymentDate: '2026-11-26',
      receivedOnOrBeforeDue: 32916,
      hasSettlement: 0,
      hasPrepayment: 0,
      lanCount: 1,
    };
    const loan = computeLoanBookRow(raw, '2026-11-28');
    const { payments } = classifyLoanPayments(loan, lines);
    const validated = applyPaymentValidation(payments, referenceCountsOf(payments));
    expect(validated.every((p) => p.dataCheckErrors.some((e) => e.code === 'DUPLICATE_REFERENCE'))).toBe(true);
    expect(validated[1].dataCheckErrors.some((e) => e.code === 'PAYMENT_AFTER_CLOSURE')).toBe(true);
    expect(aggregateReceipts(lines, '2026-11-26').totalReceived).toBe(32916);

    const afterFix = [
      lines[0],
      { ...lines[1], isValid: 0, sourceStatus: 'reversed' },
    ];
    expect(aggregateReceipts(afterFix, '2026-11-26').totalReceived).toBe(16458);
    const fixedLoan = computeLoanBookRow({ ...raw, totalReceived: 16458, receivedOnOrBeforeDue: 16458 }, '2026-11-28');
    const { payments: fixedPayments, excluded } = classifyLoanPayments(fixedLoan, afterFix);
    const fixedValidated = applyPaymentValidation(fixedPayments, referenceCountsOf(fixedPayments));
    expect(fixedValidated).toHaveLength(1);
    expect(fixedValidated[0].dataCheck).toBe('OK');
    expect(excluded).toHaveLength(1);
  });

  test('Zameer CWFP-style 319 after contract cover still classifies; do not treat as data to void', () => {
    const lines = [
      line({
        ledgerId: 1,
        loanAccount: 'IR000042',
        amount: 5000,
        referenceNo: '669756698418',
        paymentDate: '2026-11-27',
        dueDate: '2026-11-26',
        dateFromSource: 1,
        transactionId: 'COLL-PART-1-1',
      }),
      line({
        ledgerId: 2,
        loanAccount: 'IR000042',
        amount: 13500,
        referenceNo: '669704449301',
        paymentDate: '2026-11-27',
        dueDate: '2026-11-26',
        dateFromSource: 1,
        transactionId: 'COLL-PUNCH-2-1',
        sourceRemarks: 'Part payment',
      }),
      line({
        ledgerId: 3,
        loanAccount: 'IR000042',
        amount: 319,
        referenceNo: '',
        paymentDate: '2026-11-27',
        dueDate: '2026-11-26',
        dateFromSource: 0,
        sourceType: 'ledger',
        sourceId: null,
        sourceStatus: null,
        transactionId: 'LEDGER-ORPHAN-319',
        sourceRemarks: null,
      }),
    ];
    const raw = {
      loanId: 42,
      loanAccount: 'IR000042',
      cmName: 'Zameer Ahmed',
      repaymentAmountDue: 18131,
      repaymentDueDate: '2026-11-26',
      disbursalDate: '2026-10-27',
      systemStatus: 'disbursed',
      closedAt: null,
      totalReceived: 18819,
      lastPaymentDate: '2026-11-27',
      receivedOnOrBeforeDue: 0,
      hasSettlement: 0,
      hasPrepayment: 0,
      lanCount: 1,
    };
    const loan = computeLoanBookRow(raw, '2026-11-28');
    expect(loan.closedFlag).toBe(1);
    const { payments } = classifyLoanPayments(loan, lines);
    const validated = applyPaymentValidation(payments, referenceCountsOf(payments));
    const orphan = validated.find((p) => p.amountReceived === 319);
    expect(orphan.dataCheckErrors.map((e) => e.code)).toEqual(
      expect.arrayContaining(['MISSING_PAYMENT_DATE', 'PAYMENT_AFTER_CLOSURE'])
    );

    const afterFix = lines.filter((l) => l.ledgerId !== 3);
    expect(aggregateReceipts(afterFix, '2026-11-26').totalReceived).toBe(18500);
    const fixedLoan = computeLoanBookRow({ ...raw, totalReceived: 18500 }, '2026-11-28');
    const { payments: fixedPayments } = classifyLoanPayments(fixedLoan, afterFix);
    const fixedValidated = applyPaymentValidation(fixedPayments, referenceCountsOf(fixedPayments));
    expect(fixedValidated.every((p) => p.dataCheck === 'OK')).toBe(true);
  });
});
