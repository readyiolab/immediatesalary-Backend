jest.mock('../config/database', () => ({
  query: jest.fn(),
  queryAll: jest.fn(async () => []),
}));
jest.mock('../modules/admin/services/roles/permissionService', () => ({
  permissionService: {
    getEffectivePermissionsForAdmin: jest.fn(async () => ({ permissions: [] })),
  },
}));

const {
  computeBackdateDays,
  requiresElevatedApproval,
  DEFAULTS,
} = require('../modules/collection/services/collectionPaymentPolicy');
const { bandFromScore } = require('../modules/collection/services/collectionRiskService');

describe('collectionPaymentPolicy', () => {
  test('computeBackdateDays returns day gap', () => {
    expect(computeBackdateDays('2026-11-01', '2026-11-29')).toBe(28);
    expect(computeBackdateDays('2026-11-29', '2026-11-29')).toBe(0);
    expect(computeBackdateDays('bad', '2026-11-29')).toBe(0);
  });

  test('requiresElevatedApproval when backdate exceeds manager limit', () => {
    expect(
      requiresElevatedApproval({
        amount: 1000,
        backdateDays: 45,
        policy: DEFAULTS,
      })
    ).toBe(true);
    expect(
      requiresElevatedApproval({
        amount: 1000,
        backdateDays: 10,
        policy: DEFAULTS,
      })
    ).toBe(false);
  });

  test('requiresElevatedApproval when amount exceeds manager limit', () => {
    expect(
      requiresElevatedApproval({
        amount: 600000,
        backdateDays: 1,
        policy: DEFAULTS,
      })
    ).toBe(true);
  });
});

describe('collectionRiskService bands', () => {
  test('bandFromScore thresholds', () => {
    expect(bandFromScore(0)).toBe('low');
    expect(bandFromScore(30)).toBe('medium');
    expect(bandFromScore(55)).toBe('high');
    expect(bandFromScore(80)).toBe('critical');
  });
});
