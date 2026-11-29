jest.mock('../config/database', () => ({
  query: jest.fn(),
  queryAll: jest.fn(),
  update: jest.fn(),
  insert: jest.fn(),
  beginTransaction: jest.fn(),
  commit: jest.fn(),
  rollback: jest.fn(),
}));

const db = require('../config/database');
const loanBookService = require('../modules/mis/services/loanBookService');
const loanBookQuery = require('../modules/mis/services/loanBookQuery');
const { ALL_DPD_BUCKETS } = require('../modules/mis/config/loanBookConstants');

const AS_ON = '2026-09-30';

function raw(i, overrides = {}) {
  return {
    loanId: i,
    userId: 1000 + i,
    cmId: `CM${i}`,
    loanAccount: `LAN${i}`,
    leadSource: 'Direct',
    cmName: `Customer ${i}`,
    gender: 'female',
    panNo: 'ABCDE1234F',
    loanSanctioned: 10000,
    disbursalDate: `2026-08-${String(10 - (i % 9)).padStart(2, '0')}`,
    netDisbAmount: 9000,
    roiPercentPerDay: 1,
    pfPercent: 10,
    repaymentAmountDue: 12000,
    tenureDays: 30,
    repaymentDueDate: '2026-09-10',
    storedLoanCycle: i % 3 === 0 ? 2 : 1,
    systemStatus: i % 4 === 0 ? 'closed' : 'disbursed',
    closedAt: i % 4 === 0 ? '2026-09-09' : null,
    totalReceived: i % 4 === 0 ? 12000 : i * 100,
    lastPaymentDate: '2026-09-09',
    receivedOnOrBeforeDue: i % 4 === 0 ? 12000 : i * 100,
    receivedAfterDue: 0,
    lanCount: 1,
    ...overrides,
  };
}

const RAW_ROWS = Array.from({ length: 40 }, (_, k) => raw(k + 1));

function countPlaceholders(sql) {
  return (sql.match(/\?/g) || []).length;
}

beforeEach(() => {
  jest.clearAllMocks();
  db.queryAll.mockImplementation(async (sql) => (/AS lanCount/.test(sql) ? RAW_ROWS.map((r) => ({ ...r })) : []));
});

describe('loanBookService', () => {
  test('list issues exactly two queries regardless of loan count (no N+1)', async () => {
    const result = await loanBookService.getLoanBook(AS_ON, {}, { page: 1, limit: 10 });
    expect(db.queryAll).toHaveBeenCalledTimes(2);
    expect(db.query).not.toHaveBeenCalled();
    expect(result.meta).toEqual({ asOnDate: AS_ON, total: 40, page: 1, limit: 10, totalPages: 4 });
    expect(result.rows).toHaveLength(10);
    expect(result.rows[0].sNo).toBe(1);
  });

  test('as-on date is passed to the SQL and placeholders match params', async () => {
    await loanBookService.getLoanBookRows(AS_ON, { state: 'Goa', fromDate: '2026-01-01', disbMonth: '2026-08' });
    const [sql, params] = db.queryAll.mock.calls[0];
    expect(countPlaceholders(sql)).toBe(params.length);
    expect(params.filter((p) => p === AS_ON).length).toBeGreaterThanOrEqual(3);
  });

  test('monthly uses two queries; receipt and detail queries are balanced', async () => {
    await loanBookService.getMonthly(AS_ON, {}, {});
    expect(db.queryAll).toHaveBeenCalledTimes(2);
    for (const [sql, params] of db.queryAll.mock.calls) expect(countPlaceholders(sql)).toBe(params.length);

    db.queryAll.mockClear();
    await loanBookQuery.fetchReceiptLines(AS_ON, { loanId: 5 });
    const [sql, params] = db.queryAll.mock.calls[0];
    expect(countPlaceholders(sql)).toBe(params.length);
  });

  test('summary reconciles with the Loan Book rows', async () => {
    const rows = await loanBookService.getLoanBookRows(AS_ON, {});
    const summary = await loanBookService.getSummary(AS_ON, {});
    const sum = (k) => Math.round(rows.reduce((a, r) => a + r[k], 0) * 100) / 100;
    expect(summary.totalLoans).toBe(rows.length);
    expect(summary.totalOutstanding).toBe(sum('outstanding'));
    expect(summary.totalReceived).toBe(sum('totalReceived'));
    expect(summary.totalRepaymentDue).toBe(sum('repaymentAmountDue'));
    expect(summary.closedLoans + summary.activeLoans + summary.overdueLoans).toBe(rows.length);
  });

  test('DPD summary includes zero buckets and reconciles outstanding', async () => {
    const buckets = await loanBookService.getDpdSummary(AS_ON, {});
    const summary = await loanBookService.getSummary(AS_ON, {});
    expect(buckets.map((b) => b.bucket)).toEqual([...ALL_DPD_BUCKETS]);
    expect(buckets.find((b) => b.bucket === '181+').loanCount).toBe(0);
    expect(buckets.reduce((a, b) => a + b.loanCount, 0)).toBe(summary.totalLoans);
    expect(Math.round(buckets.reduce((a, b) => a + b.outstanding, 0) * 100) / 100).toBe(summary.totalOutstanding);
  });

  test('computed filters apply after calculation (case-insensitive)', async () => {
    const closed = await loanBookService.getLoanBookRows(AS_ON, { status: 'closed' });
    expect(closed).toHaveLength(10);
    expect(closed.every((r) => r.status === 'Closed')).toBe(true);

    const repeat = await loanBookService.getLoanBookRows(AS_ON, { loanType: 'Repeat' });
    expect(repeat.every((r) => r.loanCycle > 1)).toBe(true);
    expect(repeat).toHaveLength(13);

    const overdue = await loanBookService.getLoanBookRows(AS_ON, { dpdBucket: '8-30' });
    expect(overdue.every((r) => r.dpdBucket === '8-30')).toBe(true);
    expect(overdue).toHaveLength(30);

    const direct = await loanBookService.getLoanBookRows(AS_ON, { leadSource: 'direct' });
    expect(direct).toHaveLength(40);
  });

  test('rows are sorted by disbursal date and numbered', async () => {
    const rows = await loanBookService.getLoanBookRows(AS_ON, {});
    for (let i = 1; i < rows.length; i += 1) {
      expect(rows[i - 1].disbursalDate <= rows[i].disbursalDate).toBe(true);
      expect(rows[i].sNo).toBe(i + 1);
    }
  });

  test('missing as-on date is rejected', async () => {
    await expect(loanBookService.getLoanBookRows(null, {})).rejects.toMatchObject({ statusCode: 400 });
  });

  test('detail returns 404 for unknown loan', async () => {
    db.query.mockResolvedValueOnce(null);
    await expect(loanBookService.getLoanBookDetail('LAN404', AS_ON)).rejects.toMatchObject({ statusCode: 404 });
  });

  test('detail combines the Loan Book row with receipts', async () => {
    db.query.mockResolvedValueOnce({ id: 4 });
    db.queryAll.mockImplementation(async (sql) => {
      if (/AS lanCount/.test(sql)) return [raw(4)];
      return [
        { ledgerId: 1, loanId: 4, loanAccount: 'LAN4', transactionId: 'COLL-PUNCH-9-x', entryType: 'REPAYMENT', sourceType: 'punch', sourceId: '9', paymentDate: '2026-09-09', dueDate: '2026-09-10', amount: '12000.00', paymentMode: 'UPI', referenceNo: 'U1', unmapped: 0, isValid: 1, dateFromSource: 1 },
      ];
    });
    const detail = await loanBookService.getLoanBookDetail('LAN4', AS_ON);
    expect(db.queryAll).toHaveBeenCalledTimes(2);
    expect(detail.loanBook.status).toBe('Closed');
    expect(detail.payments[0]).toMatchObject({ amount: 12000, sourceId: 9, mapped: true, countedAsOn: true });
    expect(detail.paymentSummary).toMatchObject({ paymentCount: 1, totalReceived: 12000 });
    expect(detail.validation.dataCheck).toBe('OK');
  });

  test('bulk lender loan number update runs in one transaction', async () => {
    const connection = { execute: jest.fn() };
    db.beginTransaction.mockResolvedValue(connection);
    db.queryAll.mockResolvedValueOnce([{ id: 1, loan_account_number: 'LAN1' }, { id: 2, loan_account_number: 'LAN2' }]);
    const result = await loanBookService.setLenderLoanNumbersBulk(
      [
        { loanAccountNumber: 'LAN1', lenderLoanNumber: 'AARSH-1' },
        { loanAccountNumber: 'LAN2', lenderLoanNumber: '' },
        { loanAccountNumber: 'LANX', lenderLoanNumber: 'AARSH-X' },
      ],
      7
    );
    expect(db.queryAll).toHaveBeenCalledTimes(1);
    expect(connection.execute).toHaveBeenCalledTimes(2);
    expect(connection.execute.mock.calls[1][1]).toEqual([null, 2]);
    expect(db.commit).toHaveBeenCalledWith(connection);
    expect(result).toMatchObject({ updatedCount: 2, notFound: ['LANX'] });
  });

  test('bulk update rejects empty and oversized payloads', async () => {
    await expect(loanBookService.setLenderLoanNumbersBulk([], 1)).rejects.toMatchObject({ statusCode: 400 });
    const big = Array.from({ length: 1001 }, (_, i) => ({ loanAccountNumber: `L${i}` }));
    await expect(loanBookService.setLenderLoanNumbersBulk(big, 1)).rejects.toMatchObject({ statusCode: 400 });
  });
});
