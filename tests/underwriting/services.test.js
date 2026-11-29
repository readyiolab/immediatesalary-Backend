jest.mock('../../config/database', () => ({
  query: jest.fn(),
  select: jest.fn(),
  selectAll: jest.fn(),
  insert: jest.fn(),
  update: jest.fn(),
  delete: jest.fn(),
  queryAll: jest.fn(),
}));
jest.mock('../../modules/underwriting/repositories/ruleSetRepository', () => ({
  findActive: jest.fn(),
  findById: jest.fn(),
  listReasonCodes: jest.fn(),
  listShadow: jest.fn(),
  listRules: jest.fn(),
  markShadow: jest.fn(),
  activate: jest.fn(),
}));
jest.mock('../../modules/underwriting/repositories/decisionRepository', () => ({
  latest: jest.fn(),
  latestActive: jest.fn(),
  findById: jest.fn(),
  insert: jest.fn(),
  listOverrides: jest.fn(),
  insertOverride: jest.fn(),
}));
jest.mock('../../modules/underwriting/repositories/policyRepository', () => ({
  findAuthority: jest.fn(),
  listPolicy: jest.fn(),
  listLadder: jest.fn(),
}));
jest.mock('../../modules/underwriting/services/dataCollector', () => ({
  collect: jest.fn(),
}));
jest.mock('../../utils/loan/resolveApplicationRef', () => ({
  resolveApplicationRef: jest.fn(),
}));
jest.mock('../../services/audit/auditLogger', () => ({
  logAction: jest.fn(),
}));

const db = require('../../config/database');
const ruleSetRepository = require('../../modules/underwriting/repositories/ruleSetRepository');
const decisionRepository = require('../../modules/underwriting/repositories/decisionRepository');
const policyRepository = require('../../modules/underwriting/repositories/policyRepository');
const { collect } = require('../../modules/underwriting/services/dataCollector');
const { resolveApplicationRef } = require('../../utils/loan/resolveApplicationRef');
const { createDecision, getLatestDecision } = require('../../modules/underwriting/services/decisionService');
const { promote } = require('../../modules/underwriting/services/ruleSetService');

describe('underwriting services', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('returns the stored decision for the same application and rule set', async () => {
    db.query.mockResolvedValue({ product_code: 'SALARY_ADVANCE' });
    ruleSetRepository.findActive.mockResolvedValue({ id: 4, version: 1, band_cutoffs: { A: 110, B: 80, C: 50, D: 20 } });
    decisionRepository.latest.mockResolvedValue({
      id: 15,
      loan_application_id: 9,
      rule_set_id: 4,
      rule_set_version: 1,
      mode: 'ACTIVE',
      attempt_no: 1,
      outcome: 'APPROVE',
      score: 120,
      band: 'A',
      nmi: 30000,
      tenure_days: 12,
      sanction_limit: 8000,
      binding_constraint: 'LADDER',
      requested_amount: 5000,
      roi_per_day_pct: 1,
      processing_fee_pct: 10,
      processing_fee_amt: 800,
      data_status: 'ok',
      reason_codes: [],
      created_at: '2026-10-06',
    });
    ruleSetRepository.listReasonCodes.mockResolvedValue([]);

    const result = await createDecision({ loanApplicationId: 9, refresh: false });
    expect(result.reused).toBe(true);
    expect(result.decision.id).toBe(15);
    expect(result.decision.outcome).toBe('APPROVE');
    expect(collect).not.toHaveBeenCalled();
  });

  test('resolves a lead reference and returns null when no active decision exists', async () => {
    resolveApplicationRef.mockResolvedValueOnce(287);
    decisionRepository.latestActive.mockResolvedValueOnce(null);

    await expect(getLatestDecision('LM000286')).resolves.toBeNull();
    expect(resolveApplicationRef).toHaveBeenCalledWith('LM000286');
    expect(decisionRepository.latestActive).toHaveBeenCalledWith(287);
    expect(ruleSetRepository.listReasonCodes).not.toHaveBeenCalled();

    resolveApplicationRef.mockRejectedValueOnce(new Error('Application not found'));
    await expect(getLatestDecision('LM000000')).rejects.toMatchObject({
      statusCode: 404,
      message: 'Application not found',
    });
  });

  test('a maker cannot promote their own rule set', async () => {
    ruleSetRepository.findById.mockResolvedValue({
      id: 3,
      status: 'DRAFT',
      created_by: 7,
      product_code: 'SALARY_ADVANCE',
    });
    await expect(promote(3, 'SHADOW', { id: 7 }, '127.0.0.1')).rejects.toMatchObject({ statusCode: 403 });
    expect(ruleSetRepository.markShadow).not.toHaveBeenCalled();
  });

});
