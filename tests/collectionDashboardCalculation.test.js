const { buildCollectionDashboard } = require('../modules/mis/services/collectionDashboardCalculation');

const AS_ON = '2026-03-31';

function inst(overrides = {}) {
  return {
    repaymentId: 1,
    loanId: 1,
    emiNumber: 1,
    dueDate: '2026-03-10',
    amount: 1000,
    penalty: 0,
    loanStatus: 'disbursed',
    loanCycle: 1,
    tenureDays: 30,
    customerName: 'Asha',
    customerCode: 'CUS1',
    loanAccount: 'LAN1',
    state: 'Karnataka',
    agentId: 9,
    agentName: 'Ravi',
    ...overrides,
  };
}

function receipt(overrides = {}) {
  return {
    id: 1,
    loanId: 1,
    amount: 1000,
    paymentDate: '2026-03-10',
    paymentMode: 'upi',
    ...overrides,
  };
}

function report(installments, receipts, extra = {}) {
  const { filters, ...rest } = extra;
  return buildCollectionDashboard({
    asOnDate: AS_ON,
    installments,
    receipts,
    ...rest,
    filters: { fromDate: '2026-03-01', toDate: '2026-03-31', ...(filters || {}) },
  });
}

function kpi(data, id) {
  return data.kpis.find((row) => row.id === id);
}

describe('collection dashboard formulas', () => {
  test('a full on-time payment is collected and on time, with delay counted as zero', () => {
    const data = report([inst()], [receipt()]);
    expect(kpi(data, 'scheduled').value).toBe(1000);
    expect(kpi(data, 'collected').value).toBe(1000);
    expect(kpi(data, 'efficiency').value).toBe(100);
    expect(kpi(data, 'outstanding').value).toBe(0);
    expect(kpi(data, 'emiRate').value).toBe(100);
    expect(kpi(data, 'partialRate').value).toBe(0);
    expect(kpi(data, 'onTimeRate').value).toBe(100);
    expect(kpi(data, 'avgDelay').value).toBe(0);
    expect(kpi(data, 'timeToCollect').naReason).toBe('Denominator is zero');
  });

  test('a partial payment is not fully paid and the unpaid balance stays outstanding', () => {
    const data = report([inst()], [receipt({ amount: 400 })]);
    expect(kpi(data, 'collected').value).toBe(400);
    expect(kpi(data, 'efficiency').value).toBe(40);
    expect(kpi(data, 'outstanding').value).toBe(600);
    expect(kpi(data, 'emiRate').value).toBe(0);
    expect(kpi(data, 'partialRate').value).toBe(100);
    expect(kpi(data, 'onTimeRate').value).toBe(0);
    expect(data.records[0]).toMatchObject({ status: 'partially_paid', outstanding: 600, tone: 'overdue' });
  });

  test('a late full payment is collected but is not on time', () => {
    const data = report([inst({ dueDate: '2026-03-01' })], [receipt({ paymentDate: '2026-03-10' })]);
    expect(kpi(data, 'collected').value).toBe(1000);
    expect(kpi(data, 'onTimeRate').value).toBe(0);
    expect(kpi(data, 'emiRate').value).toBe(100);
    expect(kpi(data, 'avgDelay').value).toBe(9);
    expect(kpi(data, 'timeToCollect').value).toBe(9);
    expect(data.records[0].dpd).toBe(0);
  });

  test('FIFO fills the older installment before the newer one', () => {
    const data = report(
      [
        inst({ repaymentId: 1, emiNumber: 1, dueDate: '2026-03-01', amount: 1000 }),
        inst({ repaymentId: 2, emiNumber: 2, dueDate: '2026-03-20', amount: 1000 }),
      ],
      [receipt({ amount: 1500, paymentDate: '2026-03-05' })]
    );
    const rows = [...data.records].sort((a, b) => a.repaymentId - b.repaymentId);
    expect(rows[0]).toMatchObject({ allocated: 1000, outstanding: 0, status: 'paid' });
    expect(rows[1]).toMatchObject({ allocated: 500, outstanding: 500, status: 'partially_paid' });
    expect(kpi(data, 'collected').value).toBe(1500);
    expect(kpi(data, 'scheduled').value).toBe(2000);
  });

  test('a failed attempt is not a collection', () => {
    const data = report([inst()], [], {
      attempts: [{ id: 1, loanId: 1, repaymentId: 1, amount: 1000, outcome: 'failed', attemptDate: '2026-03-10' }],
    });
    expect(kpi(data, 'collected').value).toBe(0);
    expect(kpi(data, 'failedAmount').value).toBe(1000);
    expect(kpi(data, 'bounceRate').value).toBe(100);
    expect(kpi(data, 'successRate').value).toBe(0);
  });

  test('a reversal removes the newest allocation', () => {
    const data = report(
      [inst()],
      [receipt({ id: 1, amount: 1000, paymentDate: '2026-03-08' }), receipt({ id: 2, amount: -250, paymentDate: '2026-03-12' })]
    );
    expect(kpi(data, 'collected').value).toBe(750);
    expect(kpi(data, 'outstanding').value).toBe(250);
    expect(kpi(data, 'partialRate').value).toBe(100);
  });

  test('recovery of an older overdue balance stays out of this period collection efficiency', () => {
    const data = report(
      [inst({ dueDate: '2026-01-10', amount: 1000 })],
      [receipt({ amount: 400, paymentDate: '2026-03-05' })]
    );
    expect(kpi(data, 'scheduled').value).toBe(0);
    expect(kpi(data, 'efficiency').naReason).toBe('Denominator is zero');
    expect(kpi(data, 'collected').value).toBe(0);
    expect(kpi(data, 'recovery').value).toBe(40);
  });

  test('a period with no scheduled amount returns N/A instead of a percent', () => {
    const data = report([], []);
    expect(kpi(data, 'efficiency').value).toBeNull();
    expect(kpi(data, 'emiRate').naReason).toBe('Denominator is zero');
    expect(kpi(data, 'targetAchievement').naReason).toMatch(/rupee collection target/);
    expect(kpi(data, 'costPerCollection').naReason).toMatch(/operating costs/);
  });
});
