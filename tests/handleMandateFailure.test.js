/**
 * Stale failure webhooks must not mark the loan failed when a registered sibling exists.
 */

jest.mock('../config/database', () => ({
  select: jest.fn(),
  selectAll: jest.fn(),
  update: jest.fn(),
  insert: jest.fn(),
  query: jest.fn(),
}));

jest.mock('../modules/loan/services/journey/statusAuditService', () => ({
  logApplicationStatusChange: jest.fn().mockResolvedValue(true),
}));

jest.mock('../modules/admin/services/applications/applicationCache', () => ({
  clearApplicationDetailCache: jest.fn(),
}));

jest.mock('../middleware/cacheMiddleware', () => ({
  clearApplicationStakeholderCaches: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../services/payment/easebuzzAutoCollectService', () => ({
  assertReady: jest.fn(),
  generateAccessKey: jest.fn(),
  buildMandateForm: jest.fn(),
  initiateDebit: jest.fn(),
  listDebits: jest.fn(),
  listMandates: jest.fn(),
}));

jest.mock('../services/notification/notificationService', () => ({
  sendMandateAuthorizationEmail: jest.fn(),
  sendMandateAuthorizationSms: jest.fn(),
}));

const db = require('../config/database');
const TABLES = require('../config/tables');
const mandateService = require('../modules/kyc/services/mandateService');

describe('mandateService.handleMandateFailure', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    db.update.mockResolvedValue({ affectedRows: 1 });
  });

  test('marks loan failed when no registered sibling mandate remains', async () => {
    db.select.mockResolvedValueOnce({
      id: 10,
      loan_application_id: 51,
      status: 'pending',
      nach_txn_id: 'TXN-OLD',
    });
    db.selectAll.mockResolvedValueOnce([{ id: 9, status: 'failed' }]);

    await mandateService.handleMandateFailure('TXN-OLD', { reason: 'Customer rejected' });

    expect(db.update).toHaveBeenCalledWith(
      TABLES.MANDATE_REGISTRATIONS,
      expect.objectContaining({ status: 'failed' }),
      'id = ?',
      [10]
    );
    expect(db.update).toHaveBeenCalledWith(
      TABLES.LOAN_APPLICATIONS,
      expect.objectContaining({ mandate_status: 'failed' }),
      'id = ?',
      [51]
    );
  });

  test('does not mark loan failed when a registered sibling mandate exists', async () => {
    db.select.mockResolvedValueOnce({
      id: 10,
      loan_application_id: 51,
      status: 'pending',
      nach_txn_id: 'TXN-OLD',
    });
    db.selectAll.mockResolvedValueOnce([{ id: 20, status: 'registered' }]);

    await mandateService.handleMandateFailure('TXN-OLD', { reason: 'Stale failure' });

    expect(db.update).toHaveBeenCalledWith(
      TABLES.MANDATE_REGISTRATIONS,
      expect.objectContaining({ status: 'failed' }),
      'id = ?',
      [10]
    );
    const loanFailedUpdate = db.update.mock.calls.find(
      ([table, data]) =>
        table === TABLES.LOAN_APPLICATIONS && data && data.mandate_status === 'failed'
    );
    expect(loanFailedUpdate).toBeUndefined();
  });
});
