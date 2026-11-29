const {
  resolvePresentmentDate,
  defaultPresentmentDate,
} = require('../services/payment/easebuzzAutoCollectService');

/** Fixed IST morning: 2026-11-23 06:30 IST = 2026-11-23 01:00 UTC */
const NOW = new Date('2026-11-23T01:00:00.000Z');

describe('resolvePresentmentDate', () => {
  test('due in 2 days → presentment equals due (not tomorrow)', () => {
    expect(resolvePresentmentDate('2026-11-25', NOW)).toBe('2026-11-25');
  });

  test('due tomorrow → presentment equals due', () => {
    expect(resolvePresentmentDate('2026-11-24', NOW)).toBe('2026-11-24');
  });

  test('due today → presentment is tomorrow', () => {
    expect(resolvePresentmentDate('2026-11-23', NOW)).toBe('2026-11-24');
  });

  test('due yesterday (overdue) → presentment is tomorrow', () => {
    expect(resolvePresentmentDate('2026-11-22', NOW)).toBe('2026-11-24');
  });

  test('missing due → presentment is tomorrow', () => {
    expect(resolvePresentmentDate(null, NOW)).toBe('2026-11-24');
  });
});

describe('defaultPresentmentDate', () => {
  test('returns IST tomorrow from a civil date base', () => {
    expect(defaultPresentmentDate('2026-11-23')).toBe('2026-11-24');
  });
});
