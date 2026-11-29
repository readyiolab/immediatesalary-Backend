const {
  computeLoanBookRow,
  validateLoanBookRow,
  dataCheckText,
  summarize,
  dpdSummary,
  monthly,
  daysBetween,
  dpdBucketFor,
} = require('../modules/mis/services/loanBookCalculation');
const { ALL_DPD_BUCKETS, DATA_CHECK_CODES } = require('../modules/mis/config/loanBookConstants');

/** Spec sample loan (section 8): 30,000 loan, due 36,600, paid 36,000 before due. */
function rawLoan(overrides = {}) {
  return {
    loanId: 101,
    userId: 11,
    cmId: 'CM0001',
    loanAccount: 'LAN0001',
    leadId: 'LD-1',
    leadSource: 'Direct',
    cmName: 'Ravi Kumar',
    gender: 'male',
    panNo: 'abcde1234f',
    loginDate: '2026-08-01',
    city: 'Pune',
    state: 'Maharashtra',
    employerName: 'Acme',
    cibilScore: 720,
    monthlyIncome: 45000,
    loanSanctioned: 30000,
    sanctionDate: '2026-08-05',
    disbursalDate: '2026-08-07',
    netDisbAmount: 27000,
    pfDeduction: 2542.37,
    gstAmount: 457.63,
    roiPercentPerDay: 1,
    pfPercent: 10,
    repaymentAmountDue: 36600,
    tenureDays: 30,
    repaymentDueDate: '2026-09-06',
    aarshLoanNumber: null,
    storedLoanCycle: 1,
    computedLoanCycle: 1,
    systemStatus: 'closed',
    closedAt: '2026-09-04',
    totalReceived: 36000,
    lastPaymentDate: '2026-09-04',
    receivedOnOrBeforeDue: 36000,
    receivedAfterDue: 0,
    unmappedReceiptCount: 0,
    invalidReceiptCount: 0,
    hasSettlement: 0,
    hasPrepayment: 1,
    lanCount: 1,
    ...overrides,
  };
}

const openLoan = (o = {}) =>
  rawLoan({
    systemStatus: 'disbursed',
    closedAt: null,
    totalReceived: 0,
    lastPaymentDate: null,
    receivedOnOrBeforeDue: 0,
    hasPrepayment: 0,
    ...o,
  });

describe('computeLoanBookRow', () => {
  test('requires an explicit as-on date', () => {
    expect(() => computeLoanBookRow(rawLoan())).toThrow(/asOnDate/);
    expect(() => computeLoanBookRow(rawLoan(), '06-09-2026')).toThrow(/asOnDate/);
  });

  test('spec sample: pre-closed with 600 rebate, nothing outstanding', () => {
    const row = computeLoanBookRow(rawLoan(), '2026-09-30');
    expect(row).toMatchObject({
      rebateWaiver: 600,
      outstanding: 0,
      excessReceived: 0,
      closedFlag: 1,
      status: 'Closed',
      closureType: 'Pre-closed',
      maturedResolved: 1,
      dpd: 0,
      dpdBucket: 'Closed',
      dataCheck: 'OK',
      loanType: 'Fresh',
      loanCycle: 1,
      disbMonth: '2026-08',
      dueMonth: '2026-09',
      gender: 'Male',
      panNo: 'ABCDE1234F',
      roiPerDay: 0.01,
      pfPercentage: 0.1,
    });
    expect(row.dataCheckErrors).toEqual([]);
  });

  test('active on or before due date, overdue after', () => {
    expect(computeLoanBookRow(openLoan(), '2026-09-06')).toMatchObject({
      status: 'Active', dpd: 0, dpdBucket: 'Current', outstanding: 36600, closedFlag: 0, closureType: null,
    });
    expect(computeLoanBookRow(openLoan(), '2026-09-07')).toMatchObject({
      status: 'Overdue', dpd: 1, dpdBucket: '1-7', outstanding: 36600,
    });
  });

  test('partial payment reduces outstanding without rebate on an open loan', () => {
    const row = computeLoanBookRow(
      openLoan({ totalReceived: 10000, lastPaymentDate: '2026-09-10', receivedAfterDue: 10000 }),
      '2026-09-20'
    );
    expect(row).toMatchObject({ outstanding: 26600, rebateWaiver: 0, status: 'Overdue', dpd: 14, dpdBucket: '8-30' });
  });

  test('excess received is captured and loan closes regularly', () => {
    const row = computeLoanBookRow(
      rawLoan({ totalReceived: 37000, receivedOnOrBeforeDue: 0, receivedAfterDue: 37000, lastPaymentDate: '2026-09-08', closedAt: '2026-09-08', hasPrepayment: 0 }),
      '2026-09-30'
    );
    expect(row).toMatchObject({ excessReceived: 400, outstanding: 0, rebateWaiver: 0, status: 'Closed', closureType: 'Regular' });
  });

  test('settlement closure takes priority', () => {
    const row = computeLoanBookRow(
      rawLoan({ systemStatus: 'settled', totalReceived: 30000, lastPaymentDate: '2026-09-20', closedAt: '2026-09-20', hasSettlement: 1, hasPrepayment: 0 }),
      '2026-09-30'
    );
    expect(row).toMatchObject({ closureType: 'Settlement', rebateWaiver: 6600, outstanding: 0, dataCheck: 'OK' });
  });

  test('waiver after due without settlement or prepayment is flagged', () => {
    const row = computeLoanBookRow(
      rawLoan({ totalReceived: 36000, lastPaymentDate: '2026-09-10', closedAt: '2026-09-10', hasPrepayment: 0 }),
      '2026-09-30'
    );
    expect(row.closureType).toBe('Waiver');
    expect(row.dataCheckErrors.map((e) => e.code)).toContain('UNEXPLAINED_WAIVER');
  });

  test('nothing received but system closed is closure type Other', () => {
    const row = computeLoanBookRow(
      rawLoan({ totalReceived: 0, lastPaymentDate: null, receivedOnOrBeforeDue: 0, hasPrepayment: 0 }),
      '2026-09-30'
    );
    expect(row.closureType).toBe('Other');
  });

  test('historical as-on before closure ignores the later closure', () => {
    const row = computeLoanBookRow(
      rawLoan({ totalReceived: 0, lastPaymentDate: null, receivedOnOrBeforeDue: 0, closedAt: '2026-09-20', hasPrepayment: 0 }),
      '2026-09-10'
    );
    expect(row).toMatchObject({ rebateWaiver: 0, outstanding: 36600, status: 'Overdue', dpd: 4, closedFlag: 0 });
  });

  test('loan cycle decides Fresh / Repeat; stored value wins', () => {
    expect(computeLoanBookRow(rawLoan({ storedLoanCycle: 3, computedLoanCycle: 2 }), '2026-09-30')).toMatchObject({ loanCycle: 3, loanType: 'Repeat' });
    expect(computeLoanBookRow(rawLoan({ storedLoanCycle: null, computedLoanCycle: 2 }), '2026-09-30')).toMatchObject({ loanCycle: 2, loanType: 'Repeat' });
    expect(computeLoanBookRow(rawLoan({ storedLoanCycle: null, computedLoanCycle: 1 }), '2026-09-30').loanType).toBe('Fresh');
  });
});

describe('DPD buckets', () => {
  test.each([
    [0, 'Current'], [1, '1-7'], [7, '1-7'], [8, '8-30'], [30, '8-30'], [31, '31-60'], [60, '31-60'],
    [61, '61-90'], [90, '61-90'], [91, '91-180'], [180, '91-180'], [181, '181+'], [900, '181+'],
  ])('dpd %i -> %s', (dpd, bucket) => {
    expect(dpdBucketFor(dpd, false)).toBe(bucket);
  });

  test('closed always maps to Closed', () => {
    expect(dpdBucketFor(45, true)).toBe('Closed');
  });

  test('daysBetween is calendar based', () => {
    expect(daysBetween('2026-09-06', '2026-12-05')).toBe(90);
    expect(daysBetween('2026-03-28', '2026-03-30')).toBe(2);
  });
});

describe('validateLoanBookRow', () => {
  const okRow = () => computeLoanBookRow(rawLoan(), '2026-09-30');
  const codesFor = (rowPatch, ctx = {}) =>
    validateLoanBookRow({ ...okRow(), ...rowPatch }, { hasPrepayment: true, ...ctx }).errors.map((e) => e.code);

  test.each([
    ['MISSING_CM_ID', { cmId: null }],
    ['MISSING_LOAN_ACCOUNT', { loanAccount: null }],
    ['MISSING_CUSTOMER', { cmName: null }],
    ['MISSING_PAN', { panNo: null }],
    ['INVALID_PAN', { panNo: 'ABC123' }],
    ['MISSING_DISBURSAL_DATE', { disbursalDate: null }],
    ['MISSING_DUE_DATE', { repaymentDueDate: null }],
    ['INVALID_LOAN_AMOUNT', { loanSanctioned: 0 }],
    ['INVALID_REPAYMENT_AMOUNT', { repaymentAmountDue: 0 }],
    ['INVALID_TENURE', { tenureDays: 0 }],
    ['INVALID_ROI', { roiPerDay: 0 }],
    ['NEGATIVE_OUTSTANDING', { outstanding: -1 }],
    ['SYSTEM_STATUS_MISMATCH', { systemStatus: 'disbursed' }],
  ])('%s', (code, patch) => {
    expect(codesFor(patch)).toContain(code);
  });

  test.each([
    ['DUPLICATE_LAN', { lanCount: 2 }],
    ['PAYMENT_MAPPING_ERROR', { unmappedReceiptCount: 1 }],
    ['INVALID_PAYMENT_AMOUNT', { invalidReceiptCount: 1 }],
    ['UNEXPLAINED_WAIVER', { hasPrepayment: false }],
  ])('%s (context)', (code, ctx) => {
    expect(codesFor({}, ctx)).toContain(code);
  });

  test('every defined code is covered by the engine', () => {
    expect(Object.keys(DATA_CHECK_CODES)).toHaveLength(17);
  });

  test('dataCheckText joins messages', () => {
    expect(dataCheckText(okRow())).toBe('OK');
    expect(dataCheckText({ dataCheckErrors: [{ message: 'Missing PAN' }, { message: 'Invalid ROI' }] })).toBe('Missing PAN; Invalid ROI');
  });
});

describe('aggregations', () => {
  const asOn = '2026-09-30';
  const rows = [
    computeLoanBookRow(rawLoan({ loanId: 1 }), asOn),
    computeLoanBookRow(openLoan({ loanId: 2, storedLoanCycle: 2 }), asOn),
    computeLoanBookRow(openLoan({ loanId: 3, repaymentDueDate: '2026-10-15' }), asOn),
  ];

  test('summarize is a straight sum over rows', () => {
    const s = summarize(rows);
    expect(s).toMatchObject({
      totalLoans: 3,
      freshLoans: 2,
      repeatLoans: 1,
      totalRepaymentDue: 109800,
      totalReceived: 36000,
      totalRebateWaiver: 600,
      totalOutstanding: 73200,
      closedLoans: 1,
      overdueLoans: 1,
      activeLoans: 1,
      preClosedLoans: 1,
    });
    expect(s.totalRepaymentDue).toBeCloseTo(s.totalReceived + s.totalRebateWaiver + s.totalOutstanding - s.totalExcessReceived, 2);
  });

  test('dpdSummary always returns every bucket', () => {
    const buckets = dpdSummary(rows);
    expect(buckets.map((b) => b.bucket)).toEqual([...ALL_DPD_BUCKETS]);
    expect(buckets.find((b) => b.bucket === 'Closed').loanCount).toBe(1);
    expect(buckets.find((b) => b.bucket === '181+')).toEqual({ bucket: '181+', loanCount: 0, outstanding: 0 });
    expect(buckets.reduce((a, b) => a + b.loanCount, 0)).toBe(rows.length);
  });

  test('monthly groups disbursal, due and collection months', () => {
    const months = monthly(rows, [
      { loanId: 1, month: '2026-09', totalCollection: 36000, collectionOnOrBeforeDue: 36000, collectionAfterDue: 0 },
      { loanId: 999, month: '2026-09', totalCollection: 5000, collectionOnOrBeforeDue: 0, collectionAfterDue: 5000 },
    ]);
    const aug = months.find((m) => m.month === '2026-08');
    const sep = months.find((m) => m.month === '2026-09');
    const oct = months.find((m) => m.month === '2026-10');
    expect(aug).toMatchObject({ disbursedLoans: 3, disbursedAmount: 81000 });
    expect(sep).toMatchObject({ repaymentDue: 73200, totalCollection: 36000, closedLoans: 1, overdueLoans: 1 });
    expect(oct).toMatchObject({ repaymentDue: 36600, outstanding: 36600 });
  });
});
