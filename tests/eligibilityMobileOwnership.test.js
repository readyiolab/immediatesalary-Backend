/**
 * checkEligibility mobile ownership: a login-OTP-verified mobile must not be blocked
 * by stale copies of the same number on other accounts.
 * Also: email-verified users may reclaim a mobile stuck on an SMS-fail orphan pending user.
 * Mocks DB so tests run without MySQL.
 */

jest.mock('../config/database', () => ({
  select: jest.fn(),
  update: jest.fn(),
  insert: jest.fn(),
  upsert: jest.fn(),
  query: jest.fn(),
  queryAll: jest.fn(),
  count: jest.fn(),
  delete: jest.fn(),
}));

jest.mock('../modules/loan/services/credit-policy/creditPolicyService', () => ({
  evaluateReloanEligibility: jest.fn().mockResolvedValue({ allowed: true }),
}));

jest.mock('../utils/loan/loanQueryHelpers', () => ({
  fetchActiveApplication: jest.fn().mockResolvedValue(null),
  fetchRepaymentAggregate: jest.fn(),
  formatRepaymentSummary: jest.fn(),
}));

jest.mock('../modules/bre/service/breservice', () => ({ invalidateApplicationDataCache: jest.fn() }));
jest.mock('../services/bank/externalApiService', () => ({ getPincodeDetails: jest.fn() }));
jest.mock('../services/audit/eventService', () => ({}));
jest.mock('../services/audit/riskService', () => ({}));
jest.mock('../utils/identity/bloomFilterAdvanced', () => ({ add: jest.fn(), KEYS: {} }));
jest.mock('../services/infra/rabbitmqService', () => ({}));
jest.mock('../modules/admin/services/applications/assignmentService', () => ({}));
jest.mock('../modules/admin/services/allocation/creditAllocationService', () => ({
  autoAssignCreditManagers: jest.fn(),
  assignCreditManagerOnSubmit: jest.fn(),
}));

const db = require('../config/database');
const loanService = require('../modules/loan/services/application/loanService');

const USER_ID = 10;
const MOBILE = '9827725509';
const ORPHAN_ID = 99;
const STOP = new Error('STOP_AFTER_OWNERSHIP_CHECK');

const baseInput = {
  pancard: 'ABCDE1234F',
  dob: '1990-01-01',
  gender: 'male',
  personalEmail: null,
  employmentType: 'salaried',
  companyName: 'Acme',
  nextSalaryDate: '2026-10-01',
  netMonthlyIncome: 50000,
  pincode: '110001',
  state: 'Delhi',
  city: 'New Delhi',
  fullName: 'Test User',
  currentAddress: 'Somewhere',
  mobile: MOBILE,
};

function setup({
  accountUser,
  checks,
  verifiedOtherOwner = null,
  orphanOwners = null,
  orphanShellSafe = true,
  existingProfile = null,
}) {
  db.select.mockImplementation(async (table, _cols, _where, params) => {
    if (table === 'tbl_users') {
      const id = params?.[0];
      if (id === USER_ID || id == null) return accountUser;
      if (Number(id) === ORPHAN_ID) {
        return orphanShellSafe
          ? { id: ORPHAN_ID, is_mobile_verified: 0, is_email_verified: 0, email: null, status: 'pending' }
          : { id: ORPHAN_ID, is_mobile_verified: 1, is_email_verified: 0, email: null, status: 'active' };
      }
      return accountUser;
    }
    if (table === 'tbl_user_profiles') {
      if (params?.[0] === USER_ID) return existingProfile;
      return null;
    }
    return null;
  });
  db.query.mockImplementation(async (sql) => {
    if (sql.includes('closed_loans_count')) {
      return { closed_loans_count: 0, past_loans_count: 0, ...checks };
    }
    if (sql.includes('is_mobile_verified = 1')) return verifiedOtherOwner;
    if (sql.includes('application_status <>') || sql.includes("application_status NOT IN")) {
      return orphanShellSafe ? null : { id: 1 };
    }
    return null;
  });
  db.queryAll.mockImplementation(async (sql) => {
    if (sql.includes('SELECT DISTINCT u.id')) {
      return orphanOwners != null ? orphanOwners : [{ id: ORPHAN_ID }];
    }
    return { affectedRows: 1 };
  });
  db.upsert.mockRejectedValue(STOP);
}

describe('loanService.checkEligibility mobile ownership', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('verified login mobile with stale profile copy on another account passes and releases the claim', async () => {
    setup({
      accountUser: { mobile: MOBILE, is_mobile_verified: 1, is_email_verified: 0 },
      checks: { mobile_owner_id: 99, other_user_mobile_id: null },
      orphanOwners: [],
    });

    await expect(loanService.checkEligibility(USER_ID, baseInput)).rejects.toBe(STOP);

    const releaseSql = db.queryAll.mock.calls.map(([sql]) => sql);
    expect(releaseSql.some((s) => s.includes('tbl_user_profiles') && s.includes('SET mobile = NULL'))).toBe(true);
    expect(releaseSql.some((s) => s.includes('tbl_users') && s.includes('is_mobile_verified = 0'))).toBe(true);
  });

  test('verified login mobile also owned by another verified account is blocked with support message', async () => {
    setup({
      accountUser: { mobile: MOBILE, is_mobile_verified: 1, is_email_verified: 0 },
      checks: { mobile_owner_id: 99 },
      verifiedOtherOwner: { id: 99 },
    });

    await expect(loanService.checkEligibility(USER_ID, baseInput)).rejects.toThrow(/contact support/i);
    expect(db.upsert).not.toHaveBeenCalled();
  });

  test('mobile that is not the verified login mobile is still blocked before any profile write', async () => {
    setup({
      accountUser: { mobile: '9000000000', is_mobile_verified: 1, is_email_verified: 0 },
      checks: { other_user_mobile_id: 99 },
    });

    await expect(loanService.checkEligibility(USER_ID, baseInput)).rejects.toThrow(
      'This mobile number is already registered with another account'
    );
    expect(db.upsert).not.toHaveBeenCalled();
  });

  test('no stale claims: no release queries run', async () => {
    setup({
      accountUser: { mobile: MOBILE, is_mobile_verified: 1, is_email_verified: 0 },
      checks: {},
      orphanOwners: [],
    });

    await expect(loanService.checkEligibility(USER_ID, baseInput)).rejects.toBe(STOP);
    const releaseSql = db.queryAll.mock.calls.map(([sql]) => sql);
    expect(releaseSql.some((s) => s.includes('SET mobile = NULL'))).toBe(false);
  });

  test('email-verified user reclaims mobile stuck on orphan pending SMS-fail account', async () => {
    setup({
      accountUser: { mobile: null, is_mobile_verified: 0, is_email_verified: 1 },
      checks: { other_user_mobile_id: ORPHAN_ID },
      orphanOwners: [{ id: ORPHAN_ID }],
      orphanShellSafe: true,
    });

    await expect(loanService.checkEligibility(USER_ID, baseInput)).rejects.toBe(STOP);

    const releaseSql = db.queryAll.mock.calls.map(([sql]) => sql);
    expect(releaseSql.some((s) => s.includes('tbl_users') && s.includes('SET mobile = NULL'))).toBe(true);
    expect(releaseSql.some((s) => s.includes('tbl_user_profiles') && s.includes('SET mobile = NULL'))).toBe(true);
  });

  test('email-verified user still blocked when other owner has verified mobile', async () => {
    setup({
      accountUser: { mobile: null, is_mobile_verified: 0, is_email_verified: 1 },
      checks: { other_user_mobile_id: ORPHAN_ID },
      orphanOwners: [{ id: ORPHAN_ID }],
      orphanShellSafe: false,
    });

    await expect(loanService.checkEligibility(USER_ID, baseInput)).rejects.toThrow(
      'This mobile number is already registered with another account'
    );
    expect(db.upsert).not.toHaveBeenCalled();
  });
});
