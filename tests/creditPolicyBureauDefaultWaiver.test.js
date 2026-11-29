/**
 * Repeat reapply: a customer whose last loan closed normally (not settled) skips
 * bureau gates at apply start. Mocks DB so tests run without MySQL.
 */

jest.mock('../config/database', () => ({
  select: jest.fn(),
  update: jest.fn(),
  insert: jest.fn(),
  query: jest.fn(),
  queryAll: jest.fn(),
  count: jest.fn(),
}));

jest.mock('../utils/loan/loanQueryHelpers', () => ({
  fetchActiveApplication: jest.fn().mockResolvedValue(null),
}));

jest.mock('../utils/identity/bloomFilterAdvanced', () => ({
  add: jest.fn(),
  exists: jest.fn().mockResolvedValue(false),
  keys: {},
}));

const db = require('../config/database');
const creditPolicyService = require('../modules/loan/services/credit-policy/creditPolicyService');

const USER_ID = 31;
const CLOSED_LOAN_ID = 9;

function setup({
  closedCount,
  latestClosedSettled = false,
  cibil,
  settlementClosed = false,
  paidSettlementOpen = false,
}) {
  jest.spyOn(creditPolicyService, 'getPolicy').mockResolvedValue({
    MIN_CIBIL_FIRST_TIME: 600,
    MIN_CIBIL_REPEAT: 650,
    CIBIL_MAX_AGE_DAYS: 90,
    REJECT_COOL_OFF_DAYS: 90,
    SETTLEMENT_COOL_OFF_MONTHS: 12,
    MAX_BUREAU_OVERDUE_AMOUNT: 50000,
    MAX_BUREAU_DPD: 30,
  });
  jest.spyOn(creditPolicyService, '_getProfile').mockResolvedValue({
    user_id: USER_ID,
    credit_risk_status: 'clear',
    eligible_for_reloan: 1,
  });
  jest.spyOn(creditPolicyService, '_getLatestCibil').mockResolvedValue(cibil);
  jest.spyOn(creditPolicyService, '_isBlacklisted').mockResolvedValue(null);
  jest.spyOn(creditPolicyService, 'hasOnTimeClosedLoan').mockResolvedValue(false);

  db.count.mockImplementation(async (_table, where, params) =>
    params?.[1] === 'closed' ? closedCount : 0
  );
  db.select.mockResolvedValue(null);
  db.query.mockImplementation(async (sql) => {
    if (sql.includes("application_status = 'settlement_closed'")) {
      return settlementClosed ? { id: 99 } : null;
    }
    if (sql.includes('sr.user_id') && sql.includes("application_status <> 'settlement_closed'")) {
      return paidSettlementOpen ? { id: 7 } : null;
    }
    if (sql.includes('overdue_count')) return { overdue_count: 0 };
    if (sql.includes('sr.user_id')) return null;
    if (sql.includes('tbl_settlement_requests') && sql.includes('loan_application_id')) {
      return latestClosedSettled ? { id: 1 } : null;
    }
    if (sql.includes("application_status = 'closed'")) {
      return closedCount > 0 ? { id: CLOSED_LOAN_ID } : null;
    }
    return null;
  });

  creditPolicyService.invalidateReloanEligibilityCache(USER_ID);
}

const badCibil = {
  id: 1,
  cibil_score: 520,
  total_overdue_amount: 90000,
  days_past_due: 60,
  defaults_count: 1,
  settlements_count: 1,
  report_date: '2025-01-01 10:00:00',
  created_at: '2025-01-01 10:00:00',
};

const freshDefaultCibil = {
  id: 2,
  cibil_score: 720,
  total_overdue_amount: 0,
  days_past_due: 0,
  defaults_count: 1,
  settlements_count: 0,
  report_date: new Date().toISOString(),
  created_at: new Date().toISOString(),
};

describe('creditPolicyService repeat reapply bureau waiver', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  test('normally closed repeat customer is allowed despite bad or old bureau', async () => {
    setup({ closedCount: 1, cibil: badCibil });

    const result = await creditPolicyService._evaluateReloanEligibilityCore(USER_ID);
    expect(result.allowed).toBe(true);
    expect(result.bureauChecksWaived).toBe(true);
    expect(result.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ rule: 'BUREAU_CHECKS', pass: true, waived: 'REPEAT_CLOSED_LOAN' }),
      ])
    );

    const flags = await creditPolicyService.getBreCreditFlags(USER_ID);
    expect(flags.reloan_eligible_flag).toBe('Yes');
    expect(flags.bureau_default_flag).toBe('No');
    expect(flags.bureau_settlement_flag).toBe('No');
  });

  test('repeat customer whose latest closed loan was a settlement is denied on bureau default', async () => {
    setup({ closedCount: 1, latestClosedSettled: true, cibil: freshDefaultCibil });

    const result = await creditPolicyService._evaluateReloanEligibilityCore(USER_ID);
    expect(result.allowed).toBe(false);
    expect(result.code).toBe('BUREAU_DEFAULT');

    const flags = await creditPolicyService.getBreCreditFlags(USER_ID);
    expect(flags.bureau_default_flag).toBe('Yes');
  });

  test('first-time customer with bureau default is denied', async () => {
    setup({ closedCount: 0, cibil: freshDefaultCibil });

    const result = await creditPolicyService._evaluateReloanEligibilityCore(USER_ID);
    expect(result.allowed).toBe(false);
    expect(result.code).toBe('BUREAU_DEFAULT');
  });

  test('high bureau DPD is a warning, not a block', async () => {
    setup({
      closedCount: 0,
      cibil: { ...freshDefaultCibil, defaults_count: 0, days_past_due: 60 },
    });

    const result = await creditPolicyService._evaluateReloanEligibilityCore(USER_ID);
    expect(result.allowed).toBe(true);
    expect(result.warnings).toEqual([
      expect.objectContaining({ code: 'BUREAU_DPD', dpd: 60 }),
    ]);
    expect(result.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ rule: 'BUREAU_DPD', pass: false, soft: true, dpd: 60 }),
      ])
    );

    const flags = await creditPolicyService.getBreCreditFlags(USER_ID);
    expect(flags.reloan_eligible_flag).toBe('Yes');
    expect(flags.bureau_dpd_flag).toBe('Yes');
    expect(flags.bureau_max_dpd).toBe(60);
  });

  test('settlement closed customer cannot apply or reloan after eligibility is restored', async () => {
    setup({
      closedCount: 1,
      settlementClosed: true,
      cibil: freshDefaultCibil,
    });

    const result = await creditPolicyService._evaluateReloanEligibilityCore(USER_ID);
    expect(result.allowed).toBe(false);
    expect(result.code).toBe('INTERNAL_SETTLEMENT');
    expect(result.userMessage).toBe(
      'This loan was closed by settlement. A new loan or reloan is not available.'
    );
    expect(result.coolOffUntil).toBeNull();

    await expect(creditPolicyService.adminClearCoolOff(USER_ID, 1, 'clear')).rejects.toMatchObject({
      statusCode: 409,
    });
    await expect(creditPolicyService.adminRestoreEligibility(USER_ID, 1, 'restore')).rejects.toMatchObject({
      statusCode: 409,
    });
    expect(db.update).not.toHaveBeenCalled();
  });

  test('a paid settlement whose loan status is not yet updated stays blocked with no re-apply date', async () => {
    setup({
      closedCount: 1,
      paidSettlementOpen: true,
      cibil: freshDefaultCibil,
    });

    const result = await creditPolicyService._evaluateReloanEligibilityCore(USER_ID);
    expect(result.allowed).toBe(false);
    expect(result.code).toBe('INTERNAL_SETTLEMENT');
    expect(result.userMessage).toBe(
      'This loan was closed by settlement. A new loan or reloan is not available.'
    );
    expect(result.userMessage).not.toMatch(/available from/i);
  });
});
