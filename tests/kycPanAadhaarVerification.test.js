jest.mock('../config/database', () => ({
  select: jest.fn(),
  update: jest.fn().mockResolvedValue({ affected_rows: 1 }),
  insert: jest.fn().mockResolvedValue({ insertId: 7 }),
}));

jest.mock('../services/kyc/digitapPanAadhaarLinkService', () => ({
  verifyPanAadhaarLink: jest.fn(),
}));

jest.mock('../services/bank/externalApiService', () => ({ digiLockerService: {} }));
jest.mock('../services/kyc/digioService', () => ({}));
jest.mock('../services/kyc/digitapDigilockerService', () => ({}));
jest.mock('../services/payment/digitapPennyDropService', () => ({}));
jest.mock('../services/kyc/digitapFaceService', () => ({}));
jest.mock('../services/kyc/digitapEmploymentService', () => ({}));
jest.mock('../services/infra/s3Service', () => ({}));
jest.mock('../utils/loan/mediaDisplay', () => ({ enrichSelfieRecord: jest.fn() }));
jest.mock('../modules/loan/services/application/loanService', () => ({
  updateApplicationStep: jest.fn(),
  carryForwardVerifiedEkyc: jest.fn(),
  STEP_STATUS: {},
}));
jest.mock('../services/notification/notificationService', () => ({
  sendDigiLockerLinkEmail: jest.fn(),
}));

const db = require('../config/database');
const linkService = require('../services/kyc/digitapPanAadhaarLinkService');
const TABLES = require('../config/tables');
const kycService = require('../modules/kyc/services/kycService');

describe('PAN verification through Digitap link API', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('marks PAN verified only after the link API confirms LINK-001', async () => {
    db.select.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
    linkService.verifyPanAadhaarLink.mockResolvedValue({
      linked: true,
      inProgress: false,
      linkCode: 'LINK-001',
      resultCode: 101,
      requestId: 'req-1',
      clientRefNum: 'ref-1',
      message: 'Is already linked to given Aadhaar',
    });

    const result = await kycService.verifyPan(88, {
      id_no: 'ABCDE1234F',
      aadhaar: '123456789012',
    });

    expect(result.success).toBe(true);
    expect(db.update).toHaveBeenCalledWith(
      TABLES.USER_PROFILES,
      { pancard: 'ABCDE1234F', pancard_verified: 1 },
      'user_id = ?',
      [88]
    );
    const panLog = db.insert.mock.calls.find(([table]) => table === TABLES.PAN_VERIFICATIONS)[1];
    expect(JSON.stringify(panLog)).not.toContain('123456789012');
  });

  test('does not mark PAN verified for a non-linked response and records no Aadhaar', async () => {
    db.select
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ pancard: 'ABCDE1234F' });
    linkService.verifyPanAadhaarLink.mockResolvedValue({
      linked: false,
      inProgress: false,
      linkCode: 'LINK-002',
      resultCode: 103,
      requestId: 'req-2',
      clientRefNum: 'ref-2',
      message: 'PAN not linked with Aadhaar',
    });

    const result = await kycService.verifyPan(88, {
      id_no: 'ABCDE1234F',
      aadhaar: '123456789012',
    });

    expect(result.success).toBe(false);
    expect(result.wf_status).toBe('RETRY_ALLOWED');
    expect(db.update).toHaveBeenCalledWith(
      TABLES.USER_PROFILES,
      { pancard_verified: 0 },
      'user_id = ?',
      [88]
    );
    const panLog = db.insert.mock.calls.find(([table]) => table === TABLES.PAN_VERIFICATIONS)[1];
    expect(panLog.status).toBe('invalid');
    expect(JSON.stringify(panLog)).not.toContain('123456789012');
  });

  test('keeps an in-progress link result pending rather than marking it verified', async () => {
    db.select.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
    linkService.verifyPanAadhaarLink.mockResolvedValue({
      linked: false,
      inProgress: true,
      linkCode: 'LINK-011',
      resultCode: 104,
      requestId: 'req-3',
      clientRefNum: 'ref-3',
      message: 'Aadhaar PAN linking request is in progress',
    });

    const result = await kycService.verifyPan(88, {
      id_no: 'ABCDE1234F',
      aadhaar: '123456789012',
    });

    expect(result.success).toBe(false);
    expect(result.inProgress).toBe(true);
    expect(result.wf_status).toBe('IN_PROGRESS');
    expect(db.update).not.toHaveBeenCalledWith(
      TABLES.USER_PROFILES,
      expect.objectContaining({ pancard_verified: 1 }),
      expect.any(String),
      expect.any(Array)
    );
  });
});
