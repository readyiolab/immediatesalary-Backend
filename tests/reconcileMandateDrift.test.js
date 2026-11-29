/**
 * Stale loan mandate_status=failed must heal when a registered registration (UMRN) exists.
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
const { APPLICATION_STATUS } = require('../config/constants');
const mandateService = require('../modules/kyc/services/mandateService');

describe('mandateService.reconcileRegisteredMandateDrift', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    db.update.mockResolvedValue({ affectedRows: 1 });
  });

  test('heals failed loan when registered sibling has UMRN', async () => {
    db.select.mockResolvedValueOnce({
      id: 51,
      mandate_status: 'failed',
      application_status: APPLICATION_STATUS.PAYMENT_PENDING,
      customer_status: APPLICATION_STATUS.PAYMENT_PENDING,
    });
    db.selectAll.mockResolvedValueOnce([
      {
        id: 20,
        status: 'registered',
        umrn: 'SBIN7030711261075708',
        nach_txn_id: 'TXN-OK',
        mandate_request_id: 'REQ-OK',
      },
      { id: 10, status: 'failed', umrn: null, nach_txn_id: 'TXN-OLD' },
    ]);

    const result = await mandateService.reconcileRegisteredMandateDrift(51);

    expect(result.healed).toBe(true);
    expect(result.mandate_status).toBe('registered');
    expect(db.update).toHaveBeenCalledWith(
      TABLES.LOAN_APPLICATIONS,
      expect.objectContaining({ mandate_status: 'registered' }),
      'id = ?',
      [51]
    );
  });

  test('advances mandate_pending to payment_pending when healing', async () => {
    db.select.mockResolvedValueOnce({
      id: 51,
      mandate_status: 'failed',
      application_status: APPLICATION_STATUS.MANDATE_PENDING,
      customer_status: APPLICATION_STATUS.MANDATE_PENDING,
    });
    db.selectAll.mockResolvedValueOnce([
      {
        id: 20,
        status: 'registered',
        umrn: 'SBIN7030711261075708',
        nach_txn_id: 'TXN-OK',
      },
    ]);

    const result = await mandateService.reconcileRegisteredMandateDrift(51);

    expect(result.healed).toBe(true);
    expect(result.application_status).toBe(APPLICATION_STATUS.PAYMENT_PENDING);
    expect(db.update).toHaveBeenCalledWith(
      TABLES.LOAN_APPLICATIONS,
      expect.objectContaining({
        mandate_status: 'registered',
        application_status: APPLICATION_STATUS.PAYMENT_PENDING,
      }),
      'id = ?',
      [51]
    );
  });

  test('no-op when no registered registration exists', async () => {
    db.select.mockResolvedValueOnce({
      id: 51,
      mandate_status: 'failed',
      application_status: APPLICATION_STATUS.MANDATE_PENDING,
    });
    db.selectAll.mockResolvedValueOnce([{ id: 10, status: 'failed', umrn: null }]);

    const result = await mandateService.reconcileRegisteredMandateDrift(51);

    expect(result.healed).toBe(false);
    expect(db.update).not.toHaveBeenCalled();
  });
});
