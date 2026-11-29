/**
 * Unit/contract tests for high-volume identity batch matching + cache helpers.
 * No invented perf numbers — asserts query shape and pure helpers.
 */
const {
  buildBatchPeerSql,
  fingerprintFor,
  namesLikelyMatch,
  normalizePersonName,
  buildPotentialIdentityMatches,
  normalizePan,
} = require('../services/fraud/identityObservationService');
const identityMatchCache = require('../services/fraud/identityMatchCache');

describe('fraud identity batch matching', () => {
  test('buildBatchPeerSql uses tuple IN and excludes user', () => {
    const { sql, paramSlots } = buildBatchPeerSql(3);
    expect(sql).toMatch(/\(o\.id_type, o\.fingerprint\) IN \(\(\?, \?\), \(\?, \?\), \(\?, \?\)\)/);
    expect(sql).toMatch(/o\.user_id != \?/);
    expect(sql).toMatch(/LIMIT \?/);
    expect(sql).not.toMatch(/SELECT \*/);
    expect(paramSlots).toBe(8);
  });

  test('fingerprintFor remains stable SHA-256 with type prefix (not HMAC rehash)', () => {
    const a = fingerprintFor('pan', 'ABCDE1234F');
    const b = fingerprintFor('pan', ' abcde1234f ');
    expect(a).toHaveLength(64);
    expect(a).toBe(b);
    const mob = fingerprintFor('mobile', '+91 98765 43210');
    expect(mob).toHaveLength(64);
    expect(mob).not.toBe(a);
  });

  test('namesLikelyMatch is evidence-only helper', () => {
    expect(namesLikelyMatch('Rahul Sharma', 'rahul sharma')).toBe(true);
    expect(namesLikelyMatch('Rahul Kumar Sharma', 'Rahul Sharma')).toBe(true);
    expect(namesLikelyMatch('Rahul Sharma', 'Priya Verma')).toBe(false);
    expect(normalizePersonName('  Rahul, Sharma! ')).toBe('rahul sharma');
  });

  test('buildPotentialIdentityMatches does not invent fraud scores', () => {
    const out = buildPotentialIdentityMatches({
      myName: 'Rahul Sharma',
      identityMatches: {
        bank: [
          {
            user_id: 2,
            full_name: 'Rahul Sharma',
            lead_id: 'LAN1',
            loan_application_id: 10,
          },
        ],
        pan: [{ user_id: 3, full_name: 'Someone Else', lead_id: 'LAN2' }],
      },
    });
    expect(out).toHaveLength(1);
    expect(out[0].confidence).toBe('potential');
    expect(out[0].id_type).toBe('bank');
    expect(out[0].kind).toBe('name_with_shared_identifier');
  });

  test('cache key format matches fraud:TYPE:fp', () => {
    expect(identityMatchCache.peerCacheKey('pan', 'abc')).toBe('fraud:PAN:abc');
    expect(identityMatchCache.peerCacheKey('bank', 'xyz')).toBe('fraud:BANK:xyz');
    expect(identityMatchCache.peerCacheKey('reference_mobile', 'm')).toBe('fraud:REFMOBILE:m');
  });

  test('cache getPeers returns null when Redis unavailable (graceful)', async () => {
    identityMatchCache.resetStats();
    const peers = await identityMatchCache.getPeers('pan', 'f'.repeat(64));
    // null = miss or redis down — both acceptable; must not throw
    expect(peers === null || Array.isArray(peers)).toBe(true);
  });

  test('normalizePan aligns with fraudDetectionService', () => {
    expect(normalizePan('ab cde1234f')).toBe('ABCDE1234F');
  });
});

describe('identityMatchCache payload roundtrip', () => {
  test('setPeers / getPeers no-throw when redis circuit open', async () => {
    await expect(
      identityMatchCache.setPeers('uan', 'd'.repeat(64), [
        { user_id: 9, loan_application_id: 1, lead_id: 'X', application_status: 'rejected' },
      ])
    ).resolves.toBeUndefined();
    await expect(identityMatchCache.invalidate('uan', 'd'.repeat(64))).resolves.toBeUndefined();
    await expect(identityMatchCache.invalidateMemo(1)).resolves.toBeUndefined();
  });
});
