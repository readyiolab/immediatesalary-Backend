/**
 * Unit tests for mandateService.manualVerifyMandate (remark-gated ops bypass).
 * Mocks DB so tests run without MySQL / Easebuzz.
 */

jest.mock('../config/database', () => ({
  select: jest.fn(),
  update: jest.fn(),
  insert: jest.fn(),
  query: jest.fn(),
}));

jest.mock('../modules/loan/services/journey/statusAuditService', () => ({
  logApplicationStatusChange: jest.fn().mockResolvedValue(true),
}));

jest.mock('../modules/admin/services/disbursement/disbursementService', () => ({
  clearApplicationDetailCache: jest.fn(),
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
const statusAuditService = require('../modules/loan/services/journey/statusAuditService');
const mandateService = require('../modules/kyc/services/mandateService');
const { APPLICATION_STATUS } = require('../config/constants');

describe('mandateService.manualVerifyMandate', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('rejects remark shorter than 10 characters', async () => {
    await expect(mandateService.manualVerifyMandate(42, 7, 'short')).rejects.toThrow(
      /at least 10 characters/i
    );
    expect(db.select).not.toHaveBeenCalled();
  });

  test('rejects when e-sign is not completed', async () => {
    db.select.mockResolvedValueOnce({
      id: 42,
      esign_status: 'pending',
      application_status: 'esign_pending',
    });
    // signedDoc lookup returns null
    db.select.mockResolvedValueOnce(null);

    await expect(
      mandateService.manualVerifyMandate(42, 7, 'Customer completed NACH offline at branch')
    ).rejects.toThrow(/e-sign completed/i);
  });

  test('happy path: creates stub mandate and moves to payment_pending', async () => {
    // _requireEsignCompleted
    db.select
      .mockResolvedValueOnce({
        id: 42,
        esign_status: 'completed',
        application_status: APPLICATION_STATUS.ESIGN_COMPLETED,
      })
      // full application
      .mockResolvedValueOnce({
        id: 42,
        user_id: 9,
        application_status: APPLICATION_STATUS.ESIGN_COMPLETED,
        mandate_status: 'pending',
        lead_id: 'LM000042',
        approved_amount: 50000,
        total_repayment_amount: 55000,
      })
      // bank details
      .mockResolvedValueOnce({
        id: 1,
        is_verified: 1,
        is_manual_verified: 0,
        penny_drop_status: 'success',
      })
      // no existing mandate row
      .mockResolvedValueOnce(null);

    db.insert.mockResolvedValue({ insertId: 99 });
    db.update.mockResolvedValue({ affectedRows: 1 });

    const result = await mandateService.manualVerifyMandate(
      42,
      7,
      'Customer completed NACH offline at branch'
    );

    expect(result.success).toBe(true);
    expect(result.mandate_status).toBe('registered');
    expect(result.application_status).toBe(APPLICATION_STATUS.PAYMENT_PENDING);
    expect(result.is_manual_verified).toBe(1);
    expect(db.insert).toHaveBeenCalled();
    expect(db.update).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        application_status: APPLICATION_STATUS.PAYMENT_PENDING,
        mandate_status: 'registered',
      }),
      'id = ?',
      [42]
    );
    expect(statusAuditService.logApplicationStatusChange).toHaveBeenCalledWith(
      expect.objectContaining({
        applicationId: 42,
        newStatus: APPLICATION_STATUS.PAYMENT_PENDING,
        adminId: 7,
        metadata: expect.objectContaining({ workflow_action: 'mandate_registered_manual' }),
      })
    );
  });

  test('idempotent when already registered and payment_pending', async () => {
    db.select
      .mockResolvedValueOnce({
        id: 42,
        esign_status: 'completed',
        application_status: APPLICATION_STATUS.PAYMENT_PENDING,
      })
      .mockResolvedValueOnce({
        id: 42,
        user_id: 9,
        application_status: APPLICATION_STATUS.PAYMENT_PENDING,
        mandate_status: 'registered',
      });

    const result = await mandateService.manualVerifyMandate(
      42,
      7,
      'Already verified previously by ops team'
    );

    expect(result.success).toBe(true);
    expect(result.alreadyRegistered).toBe(true);
    expect(db.insert).not.toHaveBeenCalled();
    expect(statusAuditService.logApplicationStatusChange).not.toHaveBeenCalled();
  });

  test('updates existing pending mandate row instead of inserting', async () => {
    db.select
      .mockResolvedValueOnce({
        id: 42,
        esign_status: 'completed',
        application_status: APPLICATION_STATUS.MANDATE_PENDING,
      })
      .mockResolvedValueOnce({
        id: 42,
        user_id: 9,
        application_status: APPLICATION_STATUS.MANDATE_PENDING,
        mandate_status: 'pending',
        lead_id: 'LM000042',
        approved_amount: 10000,
      })
      .mockResolvedValueOnce({
        id: 1,
        is_verified: 0,
        is_manual_verified: 1,
        penny_drop_status: 'failed',
      })
      .mockResolvedValueOnce({
        id: 55,
        status: 'pending',
        umrn: null,
        loan_application_id: 42,
      });

    db.update.mockResolvedValue({ affectedRows: 1 });

    const result = await mandateService.manualVerifyMandate(
      42,
      7,
      'Digitap unavailable — manual branch NACH confirmation'
    );

    expect(result.success).toBe(true);
    expect(db.insert).not.toHaveBeenCalled();
    expect(db.update).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        status: 'registered',
        is_manual_verified: 1,
        verified_by: 7,
      }),
      'id = ?',
      [55]
    );
  });
});
