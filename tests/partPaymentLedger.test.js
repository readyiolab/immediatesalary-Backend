jest.mock('../config/database', () => ({
  beginTransaction: jest.fn(),
  commit: jest.fn(),
  rollback: jest.fn(),
  select: jest.fn(),
}));

jest.mock('../utils/common/helpers', () => ({
  getDbTimestamp: jest.fn(() => '2026-11-16 12:00:00'),
}));

jest.mock('../services/finance/ledgerService', () => ({
  postBalancedEntry: jest.fn(),
}));

jest.mock('../modules/loan/services/closure/loanClosureService', () => ({
  tryCloseLoanIfFullyPaid: jest.fn(),
}));

jest.mock('../utils/identity/customerIdentity', () => ({
  publicLoanRef: jest.fn(() => 'LAN-1'),
}));

jest.mock('../modules/collection/services/collectionService', () => ({
  getLoanSettlementDetails: jest.fn(),
}));

const db = require('../config/database');
const ledgerService = require('../services/finance/ledgerService');
const collectionService = require('../modules/collection/services/collectionService');
const loanClosureService = require('../modules/loan/services/closure/loanClosureService');
const { recordPartPayment } = require('../modules/loan/services/repayment/partPaymentService');

describe('recordPartPayment ledger consistency', () => {
  let connection;

  beforeEach(() => {
    jest.clearAllMocks();
    connection = { execute: jest.fn() };
    db.beginTransaction.mockResolvedValue(connection);
    db.select.mockResolvedValue({
      id: 1,
      user_id: 2,
      application_status: 'disbursed',
      lead_id: 'LEAD-1',
      loan_account_number: 'LAN-1',
    });
    collectionService.getLoanSettlementDetails.mockResolvedValue({ totalOutstanding: 1000 });
    connection.execute
      .mockResolvedValueOnce([{ insertId: 7 }])
      .mockResolvedValueOnce([[{ id: 11, amount: 1000, penalty_component: 0 }]])
      .mockResolvedValueOnce([{ affectedRows: 1 }]);
  });

  test('posts the ledger entry in the payment transaction before committing', async () => {
    const result = await recordPartPayment(1, 3, { amount: 200 });

    expect(result).toMatchObject({ amount: 200, allocatedAmount: 0, status: 'recorded' });
    expect(ledgerService.postBalancedEntry).toHaveBeenCalledWith(
      expect.objectContaining({ entryType: 'PART_PAYMENT', connection })
    );
    expect(ledgerService.postBalancedEntry.mock.invocationCallOrder[0])
      .toBeLessThan(db.commit.mock.invocationCallOrder[0]);
    expect(db.rollback).not.toHaveBeenCalled();
    expect(loanClosureService.tryCloseLoanIfFullyPaid).toHaveBeenCalledWith(1, {
      remarkLine: 'Auto-closed after part payment',
    });
  });

  test('rolls back the part payment when ledger posting fails', async () => {
    ledgerService.postBalancedEntry.mockRejectedValue(new Error('Ledger unavailable'));

    await expect(recordPartPayment(1, 3, { amount: 200 })).rejects.toThrow('Ledger unavailable');

    expect(db.rollback).toHaveBeenCalledWith(connection);
    expect(db.commit).not.toHaveBeenCalled();
    expect(loanClosureService.tryCloseLoanIfFullyPaid).not.toHaveBeenCalled();
  });
});
