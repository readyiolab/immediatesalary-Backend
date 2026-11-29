const { computeLoanBookRow } = require('../modules/mis/services/loanBookCalculation');
const {
  buildMaturedReport,
  applyCeFilters,
  paymentMonthCollections,
  isMatured,
} = require('../modules/mis/services/collectionEfficiencyCalculation');

const AS_ON = '2026-10-03';

function loan(overrides = {}) {
  return computeLoanBookRow({
    loanId: overrides.loanId || 1,
    userId: 1,
    cmId: 'CM1',
    loanAccount: `LAN${overrides.loanId || 1}`,
    cmName: 'Asha',
    panNo: 'ABCDE1234F',
    loanSanctioned: 20000,
    disbursalDate: '2026-09-01',
    netDisbAmount: 18000,
    roiPercentPerDay: 1,
    repaymentAmountDue: 25000,
    tenureDays: 30,
    repaymentDueDate: '2026-09-30',
    storedLoanCycle: 1,
    systemStatus: 'disbursed',
    totalReceived: 0,
    lanCount: 1,
    state: 'Karnataka',
    ...overrides,
  }, AS_ON);
}

function payment(overrides = {}) {
  return {
    loanId: 1,
    amountReceived: 10000,
    paymentDate: '2026-09-04',
    paymentMonth: '2026-09',
    timingVsDue: 'Before due date',
    paymentType: 'Part Payment',
    ...overrides,
  };
}

describe('matured collection efficiency', () => {
  test('keeps a fine paid above the repayment amount and leaves a later receipt out of on-time CE', () => {
    const row = loan({
      loanId: 1,
      repaymentAmountDue: 33600,
      totalReceived: 40000,
      receivedOnOrBeforeDue: 33300,
      receivedAfterDue: 6700,
      systemStatus: 'closed',
      closedAt: '2026-09-29',
    });
    const report = buildMaturedReport([row], AS_ON);
    const month = report.byDueMonth.rows[0];
    expect(isMatured(row, AS_ON)).toBe(true);
    expect(month).toMatchObject({
      label: 'Sep-2026',
      maturedLoans: 1,
      amountDue: 33600,
      collectedCapped: 40000,
      cePercent: 119,
      waiver: null,
      ceInclWaiverPercent: 119,
      unpaidLoans: null,
      unpaidAmount: null,
    });
    expect(month.collectedOnOrBeforeDue).toBe(33300);
    expect(month.onTimeCePercent).toBe(99.1);
    expect(report.byDueMonth.total.maturedLoans).toBe(1);
    expect(report.byDueMonth.total.amountDue).toBe(33600);
  });

  test('a paid fine is part of money received and still to collect stays zero', () => {
    const row = loan({
      loanId: 2,
      loanAccount: 'LAN000002',
      repaymentDueDate: '2026-09-30',
      repaymentAmountDue: 39600,
      totalReceived: 40392,
      receivedOnOrBeforeDue: 40392,
      systemStatus: 'closed',
      closedAt: '2026-09-30',
    });
    const month = buildMaturedReport([row], AS_ON).byDueMonth.rows[0];
    expect(month).toMatchObject({
      amountDue: 39600,
      collectedCapped: 40392,
      cePercent: 102,
      collectedOnOrBeforeDue: 40392,
      onTimeCePercent: 102,
      unpaidLoans: null,
      unpaidAmount: null,
    });
  });

  test('waiver fills the gap so unpaid is zero and CE including waiver is 100', () => {
    const row = loan({
      repaymentDueDate: '2026-09-29',
      repaymentAmountDue: 33600,
      totalReceived: 33300,
      receivedOnOrBeforeDue: 33300,
      rebateWaiver: 300,
      systemStatus: 'closed',
      closedAt: '2026-09-29',
      hasSettlement: 1,
    });
    const day = buildMaturedReport([row], AS_ON).byDueDate.rows[0];
    expect(day.label).toBe('29-Sep-2026');
    expect(day.collectedCapped).toBe(33300);
    expect(day.cePercent).toBe(99.1);
    expect(day.ceInclWaiverPercent).toBe(100);
    expect(day.unpaidAmount).toBeNull();
    expect(day.onTimeCePercent).toBe(99.1);
  });

  test('a matured loan with nothing collected is 0 percent and fully unpaid', () => {
    const row = loan({ repaymentDueDate: '2026-09-28', repaymentAmountDue: 27250, loanSanctioned: 25000 });
    const day = buildMaturedReport([row], AS_ON).byDueDate.rows[0];
    expect(day).toMatchObject({
      maturedLoans: 1,
      amountDue: 27250,
      collectedCapped: null,
      cePercent: 0,
      waiver: null,
      ceInclWaiverPercent: 0,
      collectedOnOrBeforeDue: null,
      onTimeCePercent: 0,
      unpaidLoans: 1,
      unpaidAmount: 27250,
    });
  });

  test('a loan due after the as-on date is not matured and sits in not yet due', () => {
    const future = loan({
      loanId: 2,
      repaymentDueDate: '2026-11-05',
      disbursalDate: '2026-10-05',
      outstanding: 25000,
      totalReceived: 0,
    });
    expect(isMatured(future, AS_ON)).toBe(false);
    const report = buildMaturedReport([future], AS_ON);
    expect(report.byDueMonth.rows.find((row) => row.label === 'Nov-2026').maturedLoans).toBeNull();
    expect(report.byDueMonth.total.maturedLoans).toBe(0);
    expect(report.byLoanType.rows.find((row) => row.label === 'Repeat').maturedLoans).toBeNull();
    const notYet = report.dpd.rows.find((row) => row.label === 'Not yet due');
    expect(notYet.loanCount).toBe(1);
    expect(notYet.unpaidAmount).toBe(25000);
    expect(notYet.percentOfMaturedDue).toBeNull();
    const paid = report.dpd.rows.find((row) => row.label === 'Paid');
    expect(paid.percentOfMaturedDue).toBeNull();
    expect(report.dpd.rows.find((row) => row.label === '1-7').percentOfMaturedDue).toBe(0);
  });

  test('unpaid matured loans land in the 1-7 bucket and the total matches the matured rows', () => {
    const paid = loan({
      loanId: 1,
      repaymentDueDate: '2026-09-29',
      repaymentAmountDue: 10000,
      loanSanctioned: 8000,
      totalReceived: 10000,
      receivedOnOrBeforeDue: 10000,
      systemStatus: 'closed',
      closedAt: '2026-09-29',
    });
    const late = loan({
      loanId: 2,
      repaymentDueDate: '2026-10-01',
      repaymentAmountDue: 20000,
      loanSanctioned: 15000,
      totalReceived: 5000,
      receivedOnOrBeforeDue: 5000,
      state: 'Gujarat',
      storedLoanCycle: 2,
      cibilScore: 600,
      cibilReportFound: 1,
    });
    const report = buildMaturedReport([paid, late], AS_ON);
    expect(report.byDueMonth.total).toMatchObject({
      maturedLoans: 2,
      amountDue: 30000,
      collectedCapped: 15000,
      unpaidLoans: 1,
      unpaidAmount: 15000,
    });
    expect(report.byDueMonth.total.cePercent).toBe(50);
    expect(report.byLoanType.rows.find((row) => row.label === 'Repeat').maturedLoans).toBe(1);
    expect(report.byCibilBand.rows.find((row) => row.label === '550-649').maturedLoans).toBe(1);
    expect(report.byCibilBand.rows.find((row) => row.label === 'No score').maturedLoans).toBe(1);
    expect(report.byTicketSize.rows.find((row) => row.label === 'Up to 10k').maturedLoans).toBe(1);
    expect(report.byTicketSize.rows.find((row) => row.label === '10k-20k').maturedLoans).toBe(1);
    expect(report.dpd.rows.find((row) => row.label === 'Paid').loanCount).toBe(1);
    expect(report.dpd.rows.find((row) => row.label === '1-7')).toMatchObject({
      loanCount: 1,
      unpaidAmount: 15000,
      percentOfMaturedDue: 50,
    });
    expect(report.byDisbMonth.rows.find((row) => row.label === 'Sep-2026').maturedLoans).toBe(2);
  });

  test('a non-positive bureau score is a code and a missing report is no score', () => {
    const coded = loan({ loanId: 1, cibilScore: -1, cibilReportFound: 1, cibilBand: undefined });
    const missing = loan({ loanId: 2 });
    expect(coded.cibilScore).toBeNull();
    expect(coded.cibilBand).toBe('No score (code)');
    expect(missing.cibilBand).toBe('No score');
    const bands = buildMaturedReport([coded, missing], AS_ON).byCibilBand.rows;
    expect(bands.find((row) => row.label === 'No score (code)').maturedLoans).toBe(1);
    expect(bands.find((row) => row.label === 'No score').maturedLoans).toBe(1);
    expect(bands.find((row) => row.label === '650+').maturedLoans).toBeNull();
  });

  test('filters keep fixed bands and drop loans outside the due month', () => {
    const september = loan({ loanId: 1, repaymentDueDate: '2026-09-30' });
    const october = loan({ loanId: 2, repaymentDueDate: '2026-10-02', state: 'Gujarat' });
    const filtered = applyCeFilters([september, october], { fromDueMonth: '2026-10', toDueMonth: '2026-10', state: 'Gujarat' });
    const report = buildMaturedReport(filtered, AS_ON);
    expect(report.byDueMonth.rows.map((row) => row.label)).toEqual(['Oct-2026']);
    expect(report.byDueMonth.total.maturedLoans).toBe(1);
    expect(report.byLoanType.rows).toHaveLength(2);
    expect(report.byState.rows.map((row) => row.label)).toEqual(['Gujarat']);
  });
});

describe('payment month collections', () => {
  test('several receipts split before, on and after the due date', () => {
    const rows = paymentMonthCollections([
      payment({ amountReceived: 10000, timingVsDue: 'Before due date' }),
      payment({ amountReceived: 5000, timingVsDue: 'On due date', paymentDate: '2026-09-06' }),
      payment({ amountReceived: 7000, timingVsDue: 'After due date', paymentDate: '2026-09-08' }),
    ]);
    expect(rows[0]).toMatchObject({
      month: '2026-09',
      receiptCount: 3,
      totalReceived: 22000,
      beforeDueAmount: 10000,
      onDueAmount: 5000,
      afterDueAmount: 7000,
      check: 0,
      checkStatus: 'OK',
    });
    expect(rows[0].percentOnOrBeforeDue).toBeCloseTo(68.18, 1);
  });
});
