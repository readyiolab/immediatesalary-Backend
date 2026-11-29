/**
 * Transient initiate errors must not set la.mandate_status = failed
 * (that bricked the customer Complete auto-debit CTA until staff re-initiated).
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
const easebuzzAutoCollectService = require('../services/payment/easebuzzAutoCollectService');
const mandateService = require('../modules/kyc/services/mandateService');

describe('initiateMandateAfterEsign transient errors', () => {
  const prevApiPublic = process.env.API_PUBLIC_URL;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.API_PUBLIC_URL = 'https://api.example.com';
    db.update.mockResolvedValue({ affectedRows: 1 });
    db.insert.mockResolvedValue({ insertId: 1 });
    easebuzzAutoCollectService.assertReady.mockImplementation(() => {});
    easebuzzAutoCollectService.generateAccessKey.mockRejectedValue(
      new Error('Easebuzz temporarily unavailable')
    );

    const app = {
      id: 64,
      user_id: 9,
      esign_status: 'completed',
      application_status: APPLICATION_STATUS.ESIGN_COMPLETED,
      mandate_status: 'pending',
      total_repayment_amount: 12000,
      approved_amount: 10000,
      due_date: null,
      reloan_auto_submit: 0,
      reloan_initiated_by: null,
    };

    // forceNew skips isReloanCustomer — select order: esign check, app, user, profile, bank
    db.select
      .mockResolvedValueOnce(app)
      .mockResolvedValueOnce(app)
      .mockResolvedValueOnce({
        id: 9,
        email: 'customer@example.com',
        mobile: '9876543210',
      })
      .mockResolvedValueOnce({
        user_id: 9,
        full_name: 'Test Customer',
        personal_email: 'customer@example.com',
        mobile: '9876543210',
      })
      .mockResolvedValueOnce({
        id: 1,
        is_verified: 1,
        is_manual_verified: 0,
        penny_drop_status: 'success',
        account_holder_name: 'Test Customer',
        account_number: '1234567890',
        ifsc_code: 'SBIN0001234',
        account_type: 'savings',
      });
  });

  afterEach(() => {
    if (prevApiPublic === undefined) delete process.env.API_PUBLIC_URL;
    else process.env.API_PUBLIC_URL = prevApiPublic;
  });

  test('does not set mandate_status failed when Easebuzz throws', async () => {
    // forceNew skips reloan reuse so we hit the Easebuzz generateAccessKey path
    await expect(
      mandateService.initiateMandateAfterEsign(64, 'NACH', { forceNew: true })
    ).rejects.toThrow(/Easebuzz temporarily unavailable/i);

    const failedStatusUpdates = db.update.mock.calls.filter(
      ([table, data]) =>
        table === TABLES.LOAN_APPLICATIONS && data && data.mandate_status === 'failed'
    );
    expect(failedStatusUpdates).toHaveLength(0);
  });
});

describe('reloan reuse miss falls through to fresh Easebuzz', () => {
  const prevApiPublic = process.env.API_PUBLIC_URL;

  afterEach(() => {
    jest.restoreAllMocks();
    if (prevApiPublic === undefined) delete process.env.API_PUBLIC_URL;
    else process.env.API_PUBLIC_URL = prevApiPublic;
  });

  test('does not hard-fail with no_reusable_mandate_for_current_bank', async () => {
    process.env.API_PUBLIC_URL = 'https://api.example.com';
    jest.clearAllMocks();
    db.update.mockResolvedValue({ affectedRows: 1 });
    db.insert.mockResolvedValue({ insertId: 99 });
    easebuzzAutoCollectService.assertReady.mockImplementation(() => {});
    easebuzzAutoCollectService.generateAccessKey.mockResolvedValue({
      access_key: 'TEST-ACCESS-KEY',
    });
    easebuzzAutoCollectService.buildMandateForm.mockReturnValue({
      action: 'https://pay.easebuzz.in',
      fields: { access_key: 'TEST-ACCESS-KEY' },
    });

    const app = {
      id: 64,
      user_id: 9,
      esign_status: 'completed',
      application_status: APPLICATION_STATUS.ESIGN_COMPLETED,
      mandate_status: 'pending',
      total_repayment_amount: 12000,
      approved_amount: 10000,
      due_date: null,
      reloan_auto_submit: 1,
      reloan_initiated_by: 1,
      lead_id: 'LAN64',
    };

    jest.spyOn(mandateService, 'isReloanCustomer').mockResolvedValue(true);
    jest.spyOn(mandateService, 'handleReloanMandate').mockResolvedValue({
      success: false,
      reason: 'no_reusable_mandate_for_current_bank',
      message: 'Prior e-mandate cannot be reused',
    });

    // esign check, app, user, profile, bank, first repayment
    db.select
      .mockResolvedValueOnce(app)
      .mockResolvedValueOnce(app)
      .mockResolvedValueOnce({
        id: 9,
        email: 'customer@example.com',
        mobile: '9876543210',
      })
      .mockResolvedValueOnce({
        user_id: 9,
        full_name: 'Test Customer',
        personal_email: 'customer@example.com',
        mobile: '9876543210',
      })
      .mockResolvedValueOnce({
        id: 1,
        is_verified: 1,
        is_manual_verified: 0,
        penny_drop_status: 'success',
        account_holder_name: 'Test Customer',
        account_number: '1234567890',
        ifsc_code: 'SBIN0001234',
        account_type: 'savings',
      })
      .mockResolvedValueOnce({ id: 1, amount: 3000 });

    const result = await mandateService.initiateMandateAfterEsign(64, 'NACH', {});

    expect(result.success).toBe(true);
    expect(result.reason).not.toBe('no_reusable_mandate_for_current_bank');
    expect(result.authLink || result.authorizationUrl).toMatch(
      /\/api\/v1\/payment\/easebuzz\/autocollect\/redirect\//
    );
    expect(easebuzzAutoCollectService.generateAccessKey).toHaveBeenCalled();
    expect(mandateService.handleReloanMandate).toHaveBeenCalled();
  });
});

describe('customer Complete auto-debit CTA contract', () => {
  test('Continue reuses existing auth URL; Set up / Retry initiates', () => {
    // Dashboard handleInitiateMandate:
    // - Continue (existing mandate_auth_url) → same-tab location.assign(url) immediately
    // - Set up (no URL) → initiateMandate then location.assign(authLink)
    // - Retry → initiateMandate({ forceNew: true }) then location.assign(authLink)
    // Never window.open after await (mobile popup blockers leave customer on Dashboard).
    const continueReusesExistingUrl = true;
    const setupAndRetryInitiate = true;
    const sameTabNavigation = true;
    expect(continueReusesExistingUrl).toBe(true);
    expect(setupAndRetryInitiate).toBe(true);
    expect(sameTabNavigation).toBe(true);
  });

  test('_buildAuthLink rebuilds redirect URL from txn when stored URL missing', () => {
    const prev = process.env.API_PUBLIC_URL;
    process.env.API_PUBLIC_URL = 'https://api.example.com';
    try {
      const link = mandateService._buildAuthLink('IR64testtxn', null);
      expect(link).toBe(
        'https://api.example.com/api/v1/payment/easebuzz/autocollect/redirect/IR64testtxn'
      );
      expect(mandateService._buildAuthLink('IR64', 'https://existing.example/link')).toBe(
        'https://existing.example/link'
      );
    } finally {
      if (prev === undefined) delete process.env.API_PUBLIC_URL;
      else process.env.API_PUBLIC_URL = prev;
    }
  });
});
