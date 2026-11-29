jest.mock('../config/database', () => ({
  select: jest.fn(),
  selectAll: jest.fn(),
  upsert: jest.fn(),
  update: jest.fn(),
  query: jest.fn(),
  queryAll: jest.fn(),
}));
jest.mock('../config/uploadValidation', () => ({}));
jest.mock('../services/audit/eventService', () => ({ recordEvent: jest.fn(async () => true) }));

const db = require('../config/database');
const loanService = require('../modules/loan/services/application/loanService');

const { carryForwardVerifiedEkyc, updateApplicationStep, STEP_STATUS } = loanService;

function mockDb({ kycStatus = 'verified', pancardVerified = 1, panWf = null, docTypes = [], existingStep = null } = {}) {
  db.select = jest.fn(async (table) => {
    if (table === 'tbl_ekyc_verifications') return kycStatus ? { verification_status: kycStatus } : null;
    if (table === 'tbl_user_profiles') return { pancard_verified: pancardVerified };
    if (table === 'tbl_pan_verifications') return panWf ? { wf_status: panWf } : null;
    if (table === 'tbl_application_steps') return existingStep ? { step_status: existingStep } : null;
    return null;
  });
  db.selectAll = jest.fn(async () => docTypes.map((document_type) => ({ document_type })));
  db.upsert = jest.fn(async () => ({ affectedRows: 1 }));
}

const ekycUpserts = () =>
  db.upsert.mock.calls.filter(([, row]) => row.step_name === 'ekyc').map(([, row]) => row);

describe('carryForwardVerifiedEkyc', () => {
  beforeEach(() => jest.clearAllMocks());

  test('verified KYC, verified PAN and Aadhaar/PAN photos: marks eKYC complete', async () => {
    mockDb({ docTypes: ['aadhaar_front', 'aadhaar_back', 'pan_front'] });
    await expect(carryForwardVerifiedEkyc(4, 77, { skipProfileUpdate: true })).resolves.toBe(true);
    expect(ekycUpserts()).toEqual([
      expect.objectContaining({ user_id: 4, loan_application_id: 77, step_status: STEP_STATUS.COMPLETED }),
    ]);
  });

  test('legacy aadhaar_card and pan_card documents count', async () => {
    mockDb({ pancardVerified: 0, panWf: 'VERIFIED', docTypes: ['aadhaar_card', 'pan_card'] });
    await expect(carryForwardVerifiedEkyc(4, 77, { skipProfileUpdate: true })).resolves.toBe(true);
  });

  test('KYC not verified: not marked', async () => {
    mockDb({ kycStatus: 'pending', docTypes: ['aadhaar_front', 'aadhaar_back', 'pan_front'] });
    await expect(carryForwardVerifiedEkyc(4, 77)).resolves.toBe(false);
    expect(db.upsert).not.toHaveBeenCalled();
  });

  test('PAN not verified: not marked', async () => {
    mockDb({ pancardVerified: 0, panWf: 'PENDING', docTypes: ['aadhaar_front', 'aadhaar_back', 'pan_front'] });
    await expect(carryForwardVerifiedEkyc(4, 77)).resolves.toBe(false);
  });

  test('missing Aadhaar back photo: not marked', async () => {
    mockDb({ docTypes: ['aadhaar_front', 'pan_front'] });
    await expect(carryForwardVerifiedEkyc(4, 77)).resolves.toBe(false);
    expect(db.upsert).not.toHaveBeenCalled();
  });

  test('rejected documents are excluded by the query', async () => {
    mockDb({ docTypes: ['aadhaar_front', 'aadhaar_back', 'pan_front'] });
    await carryForwardVerifiedEkyc(4, 77, { skipProfileUpdate: true });
    const [, , where, params] = db.selectAll.mock.calls[0];
    expect(where).toMatch(/verification_status IS NULL OR verification_status != \?/);
    expect(params).toEqual([4, 'rejected']);
  });
});

describe('updateApplicationStep no-downgrade', () => {
  beforeEach(() => jest.clearAllMocks());

  test('IN_PROGRESS does not overwrite a completed step', async () => {
    mockDb({ existingStep: STEP_STATUS.COMPLETED });
    await updateApplicationStep(4, 'ekyc', STEP_STATUS.IN_PROGRESS, 77);
    expect(db.upsert).not.toHaveBeenCalled();
  });

  test('IN_PROGRESS is written when step is not completed', async () => {
    mockDb({ existingStep: STEP_STATUS.PENDING });
    await updateApplicationStep(4, 'ekyc', STEP_STATUS.IN_PROGRESS, 77);
    expect(ekycUpserts()).toEqual([
      expect.objectContaining({ step_status: STEP_STATUS.IN_PROGRESS, loan_application_id: 77 }),
    ]);
  });
});
