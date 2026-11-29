/**
 * Penalty-only waiver closure rules and Account 360 posture labels.
 */

jest.mock('../config/database', () => ({
  select: jest.fn(),
  selectAll: jest.fn(),
  update: jest.fn(),
  insert: jest.fn(),
  query: jest.fn(),
  queryAll: jest.fn(),
  beginTransaction: jest.fn(),
  commit: jest.fn(),
  rollback: jest.fn(),
}));

jest.mock('../modules/collection/services/collectionService', () => ({
  getLoanSettlementDetails: jest.fn(),
  syncFollowUpForLoan: jest.fn(),
}));

jest.mock('../services/finance/ledgerService', () => ({
  postBalancedEntry: jest.fn(),
}));

jest.mock('../modules/loan/services/closure/nocScheduleService', () => ({
  scheduleNocForClosedLoan: jest.fn(),
}));

const collectionService = require('../modules/collection/services/collectionService');
const {
  validateAgreedAmount,
  computeClosurePosture,
} = require('../modules/collection/services/penaltyWaiverService');

describe('penaltyWaiverService.validateAgreedAmount', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('accepts Subash-style penalty-only settlement', async () => {
    collectionService.getLoanSettlementDetails.mockResolvedValueOnce({
      totalOutstanding: 13665.6,
      principalOutstanding: 9360,
      penaltyOutstanding: 4305.6,
      unpaidBeforeFine: 9360,
      partPaid: 0,
    });

    const out = await validateAgreedAmount(101, 10000);
    expect(out.agreed).toBe(10000);
    expect(out.waiverAmount).toBe(3665.6);
    expect(out.contractDue).toBe(9360);
  });

  test('rejects principal shortfall', async () => {
    collectionService.getLoanSettlementDetails.mockResolvedValueOnce({
      totalOutstanding: 13665.6,
      principalOutstanding: 9360,
      penaltyOutstanding: 4305.6,
      unpaidBeforeFine: 9360,
      partPaid: 0,
    });

    await expect(validateAgreedAmount(101, 8000)).rejects.toMatchObject({
      code: 'PRINCIPAL_SHORTFALL',
    });
  });
});

describe('penaltyWaiverService.computeClosurePosture', () => {
  test('maps the seven display labels', () => {
    expect(
      computeClosurePosture({ applicationStatus: 'disbursed', hasPartPayments: false })
    ).toBe('Active');
    expect(
      computeClosurePosture({ applicationStatus: 'disbursed', hasPartPayments: true })
    ).toBe('Partially Paid');
    expect(
      computeClosurePosture({ applicationStatus: 'closed' })
    ).toBe('Closed – Full Payment');
    expect(
      computeClosurePosture({ applicationStatus: 'closed_without_full_penalty' })
    ).toBe('Closed Without Full Penalty');
    expect(
      computeClosurePosture({
        applicationStatus: 'disbursed',
        waiver: { status: 'pending_approval' },
      })
    ).toBe('Waiver Pending Approval');
    expect(
      computeClosurePosture({
        applicationStatus: 'disbursed',
        waiver: { status: 'approved' },
      })
    ).toBe('Settlement Approved – Payment Pending');
    expect(
      computeClosurePosture({
        applicationStatus: 'disbursed',
        hasOpenSettlement: true,
      })
    ).toBe('Settlement Pending Approval');
  });
});
