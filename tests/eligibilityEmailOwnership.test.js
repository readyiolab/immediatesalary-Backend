/**
 * checkEligibility email ownership: mobile-verified users may reclaim an email
 * stuck on an SMS-outage orphan shell (no verified mobile, no non-draft apps).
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
const ORPHAN_ID = 99;
const MOBILE = '7338944939';
const EMAIL = 'gunnamkarthik@gmail.com';
const STOP = new Error('STOP_AFTER_OWNERSHIP_CHECK');

const baseInput = {
  pancard: 'ABCDE1234F',
  dob: '1990-01-01',
  gender: 'male',
  personalEmail: EMAIL,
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

function setup({ orphanShellSafe = true, emailOwnerId = ORPHAN_ID }) {
  let emailReleased = false;

  db.select.mockImplementation(async (table, _cols, _where, params) => {
    const id = Number(params?.[0]);
    if (table === 'tbl_users') {
      if (id === USER_ID) {
        return {
          id: USER_ID,
          mobile: MOBILE,
          is_mobile_verified: 1,
          email: null,
          is_email_verified: 0,
        };
      }
      if (id === ORPHAN_ID) {
        return orphanShellSafe
          ? {
              id: ORPHAN_ID,
              is_mobile_verified: 0,
              is_email_verified: 1,
              mobile: null,
              email: EMAIL,
              status: 'pending',
            }
          : {
              id: ORPHAN_ID,
              is_mobile_verified: 1,
              is_email_verified: 1,
              mobile: '9000000001',
              email: EMAIL,
              status: 'active',
            };
      }
      return null;
    }
    if (table === 'tbl_user_profiles') {
      return null;
    }
    return null;
  });

  db.query.mockImplementation(async (sql) => {
    if (sql.includes('closed_loans_count')) {
      return {
        closed_loans_count: 0,
        past_loans_count: 0,
        email_user_owner_id: emailReleased ? null : emailOwnerId,
        email_profile_owner_id: null,
      };
    }
    if (sql.includes('is_mobile_verified = 1') && sql.includes('mobile IN')) {
      return null;
    }
    if (sql.includes('application_status')) {
      return orphanShellSafe ? null : { id: 1 };
    }
    if (sql.includes('email_normalized') && sql.includes('tbl_users')) {
      if (emailReleased || !emailOwnerId) return null;
      return { id: emailOwnerId };
    }
    if (sql.includes('personal_email_normalized')) return null;
    if (sql.includes('tbl_admins')) return null;
    return null;
  });

  db.queryAll.mockImplementation(async (sql) => {
    if (sql.includes('SELECT DISTINCT u.id')) {
      return emailReleased || !emailOwnerId ? [] : [{ id: emailOwnerId }];
    }
    if (sql.includes('UPDATE') && (sql.includes('email = NULL') || sql.includes('personal_email = NULL'))) {
      emailReleased = true;
    }
    return { affectedRows: 1 };
  });

  db.upsert.mockRejectedValue(STOP);
}

describe('loanService.checkEligibility email ownership reclaim', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('mobile-verified user reclaims orphan email shell (admin path skips customer OTP gate)', async () => {
    setup({ orphanShellSafe: true });

    await expect(
      loanService.checkEligibility(USER_ID, baseInput, { isAdmin: true })
    ).rejects.toBe(STOP);

    const releaseSql = db.queryAll.mock.calls.map(([sql]) => sql);
    expect(releaseSql.some((s) => s.includes('tbl_users') && s.includes('email = NULL'))).toBe(true);
    expect(
      releaseSql.some((s) => s.includes('tbl_user_profiles') && s.includes('personal_email = NULL'))
    ).toBe(true);
  });

  test('still blocked when email owner has verified mobile', async () => {
    setup({ orphanShellSafe: false });

    await expect(
      loanService.checkEligibility(USER_ID, baseInput, { isAdmin: true })
    ).rejects.toThrow(/already linked with another account/i);
    expect(db.upsert).not.toHaveBeenCalled();
  });
});
