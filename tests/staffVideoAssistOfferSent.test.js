/**
 * Staff-assisted video upload / verify must advance Offer Sent cases
 * so customers leave the Accept-offer / Record screen.
 */

jest.mock('../config/database', () => ({
  select: jest.fn(),
  update: jest.fn(),
  insert: jest.fn(),
  query: jest.fn(),
  queryAll: jest.fn(),
}));

jest.mock('../services/audit/eventService', () => ({
  recordEvent: jest.fn().mockResolvedValue(true),
}));

jest.mock('../services/infra/rabbitmqService', () => ({
  publishEvent: jest.fn().mockReturnValue(true),
  publishNotification: jest.fn().mockReturnValue(true),
}));

jest.mock('../services/audit/riskService', () => ({}));
jest.mock('../utils/identity/bloomFilterAdvanced', () => ({}));
jest.mock('../services/bank/externalApiService', () => ({ getPincodeDetails: jest.fn() }));
jest.mock('../modules/bre/service/breservice', () => ({}));
jest.mock('../modules/admin/services/applications/assignmentService', () => ({}));
jest.mock('../modules/admin/services/allocation/creditAllocationService', () => ({
  assignCreditManagerOnSubmit: jest.fn(),
}));
jest.mock('../modules/admin/services/allocation/opsAllocationService', () => ({
  assignOpsManagerIfUnassigned: jest.fn().mockResolvedValue(true),
  autoAssignOpsManagers: jest.fn().mockResolvedValue(true),
}));
jest.mock('../modules/loan/services/journey/statusAuditService', () => ({
  logApplicationStatusChange: jest.fn().mockResolvedValue(true),
}));
jest.mock('../modules/loan/services/offer/offerService', () => ({
  buildCustomerOfferView: jest.fn(),
  attachRevisionInfo: jest.fn(),
  OFFER_VIEW_STATUSES: [],
  sanitizeCustomerFeeBreakdown: jest.fn(),
}));
jest.mock('../modules/loan/services/application/customerDashboardContext', () => ({
  isOfferCustomerPhase: jest.fn(),
  buildCustomerContext: jest.fn(),
}));
jest.mock('../modules/loan/services/application/reloanCarryForwardService', () => ({
  carryForwardReloanData: jest.fn(),
  carryForwardReferences: jest.fn(),
}));
jest.mock('../utils/identity/emailOwnership', () => ({
  normalizeEmail: jest.fn((e) => e),
  assertPersonalEmailAvailableForUser: jest.fn(),
}));
jest.mock('../utils/loan/mediaDisplay', () => ({
  enrichSelfieRecord: jest.fn((r) => r),
  enrichKycRecord: jest.fn((r) => r),
  resolveDisplayUrl: jest.fn(),
  enrichMediaField: jest.fn((r) => r),
}));
jest.mock('../config/dotenvConfig', () => ({
  authSmsOtpEnabled: false,
  vextroWhatsAppEnabled: false,
}));
jest.mock('../services/infra/s3Service', () => ({}));
jest.mock('../utils/loan/storageSharing', () => ({ isStorageObjectShared: jest.fn(() => false) }));
jest.mock('../modules/admin/services/applications/applicationCache', () => ({
  clearApplicationDetailCache: jest.fn(),
}));

const mockAssertEsign = jest.fn(async () => ({
  ok: false,
  message: 'skip auto esign in unit test',
  code: 'TEST_SKIP',
  applicationId: 54,
}));
const mockSendToAdmin = jest.fn();
const mockBroadcast = jest.fn();

jest.mock('../modules/kyc/services/esignService', () => ({
  assertEsignPreconditions: (...args) => mockAssertEsign(...args),
  initiateEsign: jest.fn(),
}));

jest.mock('../utils/infra/socket', () => ({
  sendToAdmin: (...args) => mockSendToAdmin(...args),
  broadcast: (...args) => mockBroadcast(...args),
}));

jest.mock('../modules/admin/services/shared/shared', () => {
  const db = require('../config/database');
  const TABLES = require('../config/tables');
  const { APPLICATION_STATUS } = require('../config/constants');
  const moment = require('moment');
  return {
    db,
    moment,
    TABLES,
    APPLICATION_STATUS,
    logAdminActivity: jest.fn().mockResolvedValue(true),
    sendVideoDeclarationVerifiedEmail: jest.fn().mockResolvedValue(true),
    sendVideoDeclarationRejectedEmail: jest.fn().mockResolvedValue(true),
    sendEsignCompletedEmail: jest.fn().mockResolvedValue(true),
    formatPagination: jest.fn(),
    rabbitmqService: require('../services/infra/rabbitmqService'),
    MESSAGE_TYPES: { VIDEO_VERIFIED: 'VIDEO_VERIFIED', VIDEO_REJECTED: 'VIDEO_REJECTED' },
  };
});

const db = require('../config/database');
const TABLES = require('../config/tables');
const { APPLICATION_STATUS } = require('../config/constants');
const loanService = require('../modules/loan/services/application/loanService');
const documentService = require('../modules/admin/services/applications/documentService');
const statusAuditService = require('../modules/loan/services/journey/statusAuditService');

async function flushImmediates() {
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setTimeout(r, 0));
}

describe('staff video assist from offer_sent', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    db.update.mockResolvedValue({ affectedRows: 1 });
    db.insert.mockResolvedValue({ insertId: 99 });
    mockAssertEsign.mockResolvedValue({
      ok: false,
      message: 'skip auto esign in unit test',
      code: 'TEST_SKIP',
      applicationId: 54,
    });
  });

  test('staff upload from offer_sent advances to video_declaration_submitted and sets offer_accepted_at', async () => {
    db.select
      .mockResolvedValueOnce({
        id: 54,
        user_id: 164,
        application_status: APPLICATION_STATUS.OFFER_SENT,
        offer_accepted_at: null,
        internal_status: 'offer_sent',
      })
      .mockResolvedValueOnce(null);

    const result = await loanService.uploadVideoDeclaration(
      164,
      54,
      's3://videos/staff-assist.mp4',
      { staffAssist: true }
    );

    expect(result.success).toBe(true);
    expect(result.status).toBe(APPLICATION_STATUS.VIDEO_DECLARATION_SUBMITTED);
    expect(db.update).toHaveBeenCalledWith(
      TABLES.LOAN_APPLICATIONS,
      expect.objectContaining({
        application_status: APPLICATION_STATUS.VIDEO_DECLARATION_SUBMITTED,
        customer_status: 'video_declaration_submitted',
        internal_status: 'offer_accepted',
        offer_accepted_at: expect.any(String),
        video_declaration_url: 's3://videos/staff-assist.mp4',
      }),
      'id = ?',
      [54]
    );
    expect(statusAuditService.logApplicationStatusChange).toHaveBeenCalledWith(
      expect.objectContaining({
        applicationId: 54,
        previousStatus: APPLICATION_STATUS.OFFER_SENT,
        newStatus: APPLICATION_STATUS.VIDEO_DECLARATION_SUBMITTED,
      })
    );
  });

  test('verify from offer_sent with existing video moves to esign_pending', async () => {
    db.query.mockResolvedValueOnce({
      id: 54,
      lead_id: 'LM000149',
      loan_account_number: 'IR000054',
      user_id: 164,
      application_status: APPLICATION_STATUS.OFFER_SENT,
      video_declaration_url: 's3://videos/staff-assist.mp4',
      created_at: '2026-11-10 18:25:00',
      offer_accepted_at: null,
      email: 'customer@example.com',
      mobile: '9999999999',
      full_name: 'Arnada Prasanna Jena',
      personal_email: null,
    });
    db.select.mockResolvedValueOnce({ id: 12, status: 'submitted' });

    const result = await documentService.verifyVideoDeclaration(54, 'accept', null, 7);

    expect(result.success).toBe(true);
    expect(result.status).toBe(APPLICATION_STATUS.ESIGN_PENDING);
    expect(db.update).toHaveBeenCalledWith(
      TABLES.VIDEO_DECLARATIONS,
      expect.objectContaining({ status: 'verified', reviewed_by: 7 }),
      'id = ?',
      [12]
    );
    expect(db.update).toHaveBeenCalledWith(
      TABLES.LOAN_APPLICATIONS,
      expect.objectContaining({
        application_status: APPLICATION_STATUS.ESIGN_PENDING,
        customer_status: 'esign_pending',
        offer_accepted_at: expect.any(String),
        video_verified_at: expect.any(String),
      }),
      'id = ?',
      [54]
    );

    await flushImmediates();
  });
});

describe('CreditVerificationTab past-verification contract', () => {
  function showAsVerified(applicationStatus, videoStatus) {
    const isVideoVerified = ['verified', 'approved'].includes(String(videoStatus || '').toLowerCase());
    const isPastVerification = [
      'esign_pending', 'esign_completed', 'mandate_pending',
      'payment_pending', 'disbursed', 'closed',
    ].includes(applicationStatus);
    return isVideoVerified || isPastVerification;
  }

  test('offer_sent + submitted video is NOT labeled Verified', () => {
    expect(showAsVerified('offer_sent', 'submitted')).toBe(false);
  });

  test('offer_sent + verified video row IS labeled Verified', () => {
    expect(showAsVerified('offer_sent', 'verified')).toBe(true);
  });

  test('esign_pending counts as past verification', () => {
    expect(showAsVerified('esign_pending', 'submitted')).toBe(true);
  });
});
