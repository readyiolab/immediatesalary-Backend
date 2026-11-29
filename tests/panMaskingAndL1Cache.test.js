const {
  APP_DETAIL_L1,
  APP_DETAIL_TTL_MS,
  STATUS_COUNTS_L1,
  STATUS_COUNTS_TTL_MS,
  ROLE_VIEW_STATUSES_L1,
  ROLE_VIEW_STATUSES_TTL_MS,
  clearApplicationDetailCache,
  clearStatusCountsForAdmins,
  applyLocalInvalidation,
  appDetailCacheKey,
} = require('../modules/admin/services/applications/applicationCache');
const applicationQueryService = require('../modules/admin/services/applications/applicationQueryService');
const db = require('../config/database');
const { logAdminActivity } = require('../modules/admin/services/shared/shared');

jest.mock('../config/database', () => ({
  query: jest.fn(),
  queryAll: jest.fn(),
  selectAll: jest.fn(),
  select: jest.fn(),
  insert: jest.fn(),
  update: jest.fn(),
}));

jest.mock('../modules/admin/services/shared/shared', () => {
  const actual = jest.requireActual('../modules/admin/services/shared/shared');
  return {
    ...actual,
    logAdminActivity: jest.fn().mockResolvedValue({ insertId: 1 }),
  };
});

describe('Phase 1: PAN Masking & getUnmaskedPan', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('profile in _loadLoanApplicationDetails exposes only pancard_masked, not pancard', async () => {
    const mockApp = {
      id: 999,
      user_id: 123,
      customer_code: 'LM123',
      profile_id: 456,
      profile_full_name: 'John Doe',
      profile_pancard: 'ABCDE1234F',
      profile_pancard_verified: 1,
      profile_mobile: '9876543210',
      login_mobile: '9876543210',
      application_status: 'submitted',
    };

    db.query.mockResolvedValue(mockApp);
    db.selectAll.mockResolvedValue([]);
    db.queryAll.mockResolvedValue([]);

    const details = await applicationQueryService._loadLoanApplicationDetails(999);

    expect(details).toBeDefined();
    expect(details.profile).toBeDefined();
    // Raw pancard must be undefined on profile
    expect(details.profile.pancard).toBeUndefined();
    // Masked pancard must be present
    expect(details.profile.pancard_masked).toBe('ABCDE****F');
    expect(details.profile.pancard_verified).toBe(1);
    // Raw profile_pancard stripped from application object
    expect(details.application.profile_pancard).toBeUndefined();
  });

  test('getUnmaskedPan retrieves raw PAN and logs VIEW_UNMASKED_PAN audit event', async () => {
    db.query.mockResolvedValue({
      profile_id: 456,
      user_id: 123,
      customer_code: 'LM123',
      pancard: 'abcde1234f',
      pancard_verified: 1,
    });

    const result = await applicationQueryService.getUnmaskedPan(999, 42, '192.168.1.100');

    expect(result).toEqual({
      pancard: 'ABCDE1234F',
      pancard_masked: 'ABCDE****F',
      pancard_verified: 1,
      user_id: 123,
      customer_code: 'LM123',
    });

    expect(logAdminActivity).toHaveBeenCalledWith(
      42,
      'VIEW_UNMASKED_PAN',
      'tbl_user_profiles',
      456,
      123,
      null,
      { action: 'VIEW_UNMASKED_PAN', customer_code: 'LM123' },
      '192.168.1.100'
    );
  });
});

describe('Phase 1: In-memory L1 Cache Staleness & Pub/Sub Invalidation', () => {
  test('L1 TTL values match production cache windows', () => {
    expect(APP_DETAIL_TTL_MS).toBe(30000);
    expect(STATUS_COUNTS_TTL_MS).toBe(180000);
    expect(ROLE_VIEW_STATUSES_TTL_MS).toBe(60000);
  });

  test('applyLocalInvalidation clears local L1 maps upon remote message', () => {
    const key = appDetailCacheKey(888);
    APP_DETAIL_L1.set(key, { data: { id: 888 }, ts: Date.now() });
    expect(APP_DETAIL_L1.has(key)).toBe(true);

    applyLocalInvalidation({
      action: 'clearDetail',
      applicationId: 888,
      key,
    });
    expect(APP_DETAIL_L1.has(key)).toBe(false);

    STATUS_COUNTS_L1.set('counts:filter:5', { data: 10 });
    STATUS_COUNTS_L1.set('counts:filter:7', { data: 20 });
    applyLocalInvalidation({
      action: 'clearStatusCounts',
      adminIds: [5],
    });
    expect(STATUS_COUNTS_L1.has('counts:filter:5')).toBe(false);
    expect(STATUS_COUNTS_L1.has('counts:filter:7')).toBe(true);

    ROLE_VIEW_STATUSES_L1.set('role:1', [1, 2]);
    applyLocalInvalidation({
      action: 'clearRoleStatuses',
    });
    expect(ROLE_VIEW_STATUSES_L1.size).toBe(0);
  });
});
