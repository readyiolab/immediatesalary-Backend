/**
 * presentDebit: penalty-aware debit + mandate_amount cap + breakdown.
 */

jest.mock('../config/database', () => ({
  select: jest.fn(),
  update: jest.fn(),
  insert: jest.fn(),
  query: jest.fn(),
  queryAll: jest.fn(),
}));

jest.mock('../services/payment/easebuzzAutoCollectService', () => {
  const moment = require('moment');
  return {
    assertReady: jest.fn(),
    defaultPresentmentDate: jest.fn(() => moment().add(1, 'day').format('YYYY-MM-DD')),
    generateAccessKey: jest.fn(),
    buildMandateForm: jest.fn(),
    initiateDebit: jest.fn(),
    retrieveDebit: jest.fn(),
    listDebits: jest.fn(),
    listMandates: jest.fn(),
  };
});

jest.mock('../services/notification/notificationService', () => ({
  sendMandateAuthorizationEmail: jest.fn(),
  sendMandateAuthorizationSms: jest.fn(),
}));

jest.mock('../config/dotenvConfig', () => ({
  easebuzzAutoCollectMockMode: false,
}));

const moment = require('moment');
const db = require('../config/database');
const easebuzzAutoCollectService = require('../services/payment/easebuzzAutoCollectService');
const mandateService = require('../modules/kyc/services/mandateService');

describe('mandateService.presentDebit / buildDebitBreakdown', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(mandateService, 'refreshMandateStatus').mockResolvedValue(null);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('buildDebitBreakdown includes live penalty and separates mandate max', async () => {
    db.query.mockResolvedValueOnce({ paid_so_far: 0 });
    const due = moment().subtract(5, 'days').format('YYYY-MM-DD');
    const breakdown = await mandateService.buildDebitBreakdown(
      { id: 11, loan_application_id: 9, amount: 1000, due_date: due, status: 'pending', penalty_component: 0 },
      { mandate_amount: 3000, status: 'registered' }
    );

    expect(breakdown.regularAmount).toBe(1000);
    expect(breakdown.penaltyAmount).toBe(100); // 2%/day × 5
    expect(breakdown.debitAmount).toBe(1100);
    expect(breakdown.mandateMax).toBe(3000);
    expect(breakdown.remainingCapacity).toBe(1900);
    expect(breakdown.isOverdue).toBe(true);
  });

  test('rejects when debitAmount exceeds mandate_amount', async () => {
    const due = moment().subtract(10, 'days').format('YYYY-MM-DD');
    db.select
      .mockResolvedValueOnce({
        id: 55,
        loan_application_id: 9,
        user_id: 3,
        amount: 5000,
        due_date: due,
        status: 'pending',
        penalty_component: 0,
      });

    jest.spyOn(mandateService, 'getMandateByApplication').mockResolvedValue({
      id: 1,
      status: 'registered',
      mandate_amount: 3000,
      nach_txn_id: 'IR9TXN',
      mandate_type: 'ENACH',
    });
    db.query.mockResolvedValueOnce({ paid_so_far: 0 }); // part payments

    await expect(mandateService.presentDebit(55)).rejects.toMatchObject({
      code: 'OVER_MANDATE_CAP',
    });
    expect(easebuzzAutoCollectService.initiateDebit).not.toHaveBeenCalled();
  });

  test('presents debit with penalty when under mandate max', async () => {
    const due = moment().subtract(2, 'days').format('YYYY-MM-DD');
    db.select.mockResolvedValueOnce({
      id: 66,
      loan_application_id: 9,
      user_id: 3,
      amount: 1000,
      due_date: due,
      status: 'pending',
      penalty_component: 0,
    });

    jest.spyOn(mandateService, 'getMandateByApplication').mockResolvedValue({
      id: 1,
      status: 'registered',
      mandate_amount: 3000,
      nach_txn_id: 'IR9TXN',
      mandate_type: 'ENACH',
    });

    // part payments + in-flight check
    db.query
      .mockResolvedValueOnce({ paid_so_far: 0 })
      .mockResolvedValueOnce([]);

    easebuzzAutoCollectService.retrieveDebit.mockRejectedValueOnce(new Error('not found'));
    easebuzzAutoCollectService.initiateDebit.mockResolvedValueOnce({
      success: true,
      data: { id: 'DEB123' },
    });
    db.insert.mockResolvedValueOnce({ insertId: 1 });
    db.update.mockResolvedValueOnce(true);

    const out = await mandateService.presentDebit(66);
    expect(out.success).toBe(true);
    expect(out.regularAmount).toBe(1000);
    expect(out.penaltyAmount).toBe(40); // 2% × 2 days
    expect(out.debitAmount).toBe(1040);
    expect(out.mandateMax).toBe(3000);
    expect(out.remainingCapacity).toBe(1960);
    const expectedPresentment = require('moment')().add(1, 'day').format('YYYY-MM-DD');
    expect(easebuzzAutoCollectService.initiateDebit).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 1040,
        merchantRequestNumber: 'EBDR66',
        presentmentDate: expectedPresentment,
      })
    );
  });
});
