/**
 * Overdue-eligible amount breakdown keeps regular / penalty / mandate max separate.
 */

jest.mock('../config/database', () => ({
  select: jest.fn(),
  update: jest.fn(),
  insert: jest.fn(),
  query: jest.fn(),
  queryAll: jest.fn(),
}));

jest.mock('../services/payment/easebuzzAutoCollectService', () => ({
  assertReady: jest.fn(),
  initiateDebit: jest.fn(),
  retrieveDebit: jest.fn(),
  listDebits: jest.fn(),
  listMandates: jest.fn(),
}));

jest.mock('../services/notification/notificationService', () => ({
  sendMandateAuthorizationEmail: jest.fn(),
  sendMandateAuthorizationSms: jest.fn(),
}));

const moment = require('moment');
const db = require('../config/database');
const mandateService = require('../modules/kyc/services/mandateService');

describe('overdue eligible breakdown fields', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('returns seven separate amount fields for overdue EMI', async () => {
    db.query.mockResolvedValueOnce({ paid_so_far: 250 });
    const due = moment().subtract(3, 'days').format('YYYY-MM-DD');
    const b = await mandateService.buildDebitBreakdown(
      { id: 77, loan_application_id: 9, amount: 2000, due_date: due, status: 'overdue', penalty_component: 0 },
      { mandate_amount: 6000, status: 'registered' }
    );

    // regular 2000 + penalty 120 (2%×3) − paid 250 = 1870
    expect(b).toEqual(
      expect.objectContaining({
        regularAmount: 2000,
        penaltyAmount: 120,
        paidSoFar: 250,
        outstanding: 1870,
        debitAmount: 1870,
        mandateMax: 6000,
        remainingCapacity: 4130,
      })
    );
    expect(Object.keys(b)).toEqual(
      expect.arrayContaining([
        'regularAmount',
        'penaltyAmount',
        'paidSoFar',
        'outstanding',
        'debitAmount',
        'mandateMax',
        'remainingCapacity',
      ])
    );
  });
});
