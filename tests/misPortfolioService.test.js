jest.mock('../config/database', () => ({
  query: jest.fn(),
  queryAll: jest.fn(),
  update: jest.fn(),
  insert: jest.fn(),
  beginTransaction: jest.fn(),
  commit: jest.fn(),
  rollback: jest.fn(),
}));

const XLSX = require('xlsx');
const db = require('../config/database');
const { getPortfolio, clearPortfolioCache } = require('../modules/mis/services/loanPortfolioService');
const { getReconciliation, reconcilePortfolio } = require('../modules/mis/services/misReconciliationService');
const { exportCombined } = require('../modules/mis/services/misExportService');
const { PAYMENTS_LEDGER_COLUMNS } = require('../modules/mis/config/paymentsLedgerColumns');

const AS_ON = '2026-09-30';

function rawLoan(id, overrides = {}) {
  return {
    loanId: id,
    userId: 10 + id,
    cmId: `CM${id}`,
    loanAccount: `LAN${id}`,
    cmName: `Customer ${id}`,
    panNo: 'ABCDE1234F',
    gender: 'female',
    loanSanctioned: 30000,
    disbursalDate: '2026-08-07',
    netDisbAmount: 27000,
    roiPercentPerDay: 1,
    pfPercent: 10,
    repaymentAmountDue: 36600,
    tenureDays: 30,
    repaymentDueDate: '2026-09-06',
    storedLoanCycle: 1,
    systemStatus: 'closed',
    closedAt: '2026-09-04',
    hasPrepayment: 1,
    lanCount: 1,
    ...overrides,
  };
}

function receipt(loanId, amount, overrides = {}) {
  return {
    ledgerId: loanId * 10,
    loanId,
    loanAccount: `LAN${loanId}`,
    cmId: `CM${loanId}`,
    customerName: `Customer ${loanId}`,
    dueDate: '2026-09-06',
    paymentDate: '2026-09-04',
    amount,
    referenceNo: `UTR${loanId}`,
    isValid: 1,
    dateFromSource: 1,
    unmapped: 0,
    ...overrides,
  };
}

beforeEach(() => {
  clearPortfolioCache();
  jest.clearAllMocks();
  db.queryAll.mockImplementation(async (sql) => {
    if (/AS lanCount/.test(sql)) return [rawLoan(1), rawLoan(2, { systemStatus: 'disbursed', closedAt: null, hasPrepayment: 0, repaymentDueDate: '2026-10-15' })];
    return [receipt(1, 36000), receipt(2, 5000, { isValid: 0, sourceStatus: 'reversed', paymentDate: '2026-09-01' })];
  });
});

describe('shared portfolio', () => {
  test('uses two queries however many loans and receipts there are', async () => {
    const portfolio = await getPortfolio(AS_ON, {});
    expect(db.queryAll).toHaveBeenCalledTimes(2);
    expect(portfolio.loans).toHaveLength(2);
    expect(portfolio.payments).toHaveLength(1);
    expect(portfolio.excludedPayments).toHaveLength(1);
  });

  test('a second call for the same as-on date does not query again', async () => {
    await getPortfolio(AS_ON, {});
    expect(db.queryAll).toHaveBeenCalledTimes(2);
    await getPortfolio(AS_ON, {});
    expect(db.queryAll).toHaveBeenCalledTimes(2);
  });

  test('loan book total received equals the payments ledger, per loan', async () => {
    const portfolio = await getPortfolio(AS_ON, {});
    for (const loan of portfolio.loans) {
      const ledger = portfolio.payments
        .filter((p) => Number(p.loanId) === Number(loan.loanId))
        .reduce((acc, p) => acc + p.amountReceived, 0);
      expect(loan.totalReceived).toBe(Math.round(ledger * 100) / 100);
    }
    const recon = await getReconciliation(AS_ON);
    expect(recon).toMatchObject({ status: 'OK', difference: 0, loans: [] });
    expect(recon.loanBookTotalReceived).toBe(recon.paymentsLedgerTotalReceived);
  });

  test('a mismatched portfolio is reported with the loan account', () => {
    const broken = {
      loans: [{ loanId: 9, loanAccount: 'LAN9', totalReceived: 15000, dueMonth: '2026-09', repaymentDueDate: '2026-09-06', repaymentAmountDue: 15000, rebateWaiver: 0, receivedOnOrBeforeDue: 15000, receivedAfterDue: 0, outstanding: 0, excessReceived: 0, closedFlag: 1, disbursalDate: '2026-08-01' }],
      payments: [{ loanId: 9, loanAccount: 'LAN9', amountReceived: 0, paymentMonth: '2026-09', timingVsDue: 'Before due date' }],
    };
    const recon = reconcilePortfolio(broken, AS_ON);
    expect(recon.status).toBe('ERROR');
    expect(recon.difference).toBe(15000);
    expect(recon.loans).toEqual([
      expect.objectContaining({ loanAccount: 'LAN9', difference: 15000 }),
    ]);
  });

  test('combined workbook contains every report', async () => {
    const out = await exportCombined(AS_ON);
    const wb = XLSX.read(out.body, { type: 'buffer' });
    expect(wb.SheetNames).toEqual(['Loan Book', 'Payments Ledger', 'Collection Efficiency', 'Collection Dashboard', 'Reconciliation', 'Report Info', 'Settings']);
    const ledger = XLSX.utils.sheet_to_json(wb.Sheets['Payments Ledger'], { header: 1 });
    expect(ledger[0]).toEqual(PAYMENTS_LEDGER_COLUMNS.map((c) => c.header));
    expect(ledger[1][1]).toBe('LAN1');
    expect(ledger[1][2]).toBe(36000);
  });
});
