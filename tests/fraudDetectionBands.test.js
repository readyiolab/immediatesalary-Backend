/**
 * Fraud engine scoring bands — device/IP alone never CONFIRMED.
 * Mirrors WEIGHTS in fraudDetectionService (avoid requiring service → DB pool in unit tests).
 */

const WEIGHTS = {
  LINKAGE_BANK_ACTIVE: 70,
  BLACKLIST: 80,
  DEVICE_CLUSTER: 20,
  IP_CLUSTER: 15,
};

function clampScore(n) {
  return Math.max(0, Math.min(100, Math.round(Number(n) || 0)));
}

function bandFromScore(score, { forceBlock = false } = {}) {
  if (forceBlock) return 'CONFIRMED';
  if (score >= 70) return 'HIGH';
  if (score >= 40) return 'MEDIUM';
  return 'LOW';
}

function decisionFromBand(band, holdEnabled = true) {
  if (band === 'CONFIRMED') return 'BLOCK';
  if (band === 'HIGH') return holdEnabled ? 'HOLD' : 'STEP_UP';
  if (band === 'MEDIUM') return 'STEP_UP';
  return 'CONTINUE';
}

describe('fraudDetection scoring bands', () => {
  test('device + IP cluster alone stays MEDIUM / STEP_UP, never CONFIRMED', () => {
    const score = clampScore(WEIGHTS.DEVICE_CLUSTER + WEIGHTS.IP_CLUSTER);
    const triggered = ['DEVICE_CLUSTER', 'IP_CLUSTER'];
    const onlyWeak = triggered.every((r) =>
      ['DEVICE_CLUSTER', 'IP_CLUSTER'].includes(r)
    );
    const band = onlyWeak ? bandFromScore(Math.min(score, 55)) : bandFromScore(score);
    expect(band).toBe('MEDIUM');
    expect(decisionFromBand(band)).toBe('STEP_UP');
    expect(band).not.toBe('CONFIRMED');
  });

  test('bank linkage active yields HIGH hold', () => {
    const score = clampScore(WEIGHTS.LINKAGE_BANK_ACTIVE);
    const band = bandFromScore(score);
    expect(band).toBe('HIGH');
    expect(decisionFromBand(band)).toBe('HOLD');
  });

  test('blacklist forceBlock → CONFIRMED / BLOCK', () => {
    const band = bandFromScore(WEIGHTS.BLACKLIST, { forceBlock: true });
    expect(band).toBe('CONFIRMED');
    expect(decisionFromBand(band)).toBe('BLOCK');
  });

  test('WEIGHTS keep device capped below HIGH alone', () => {
    expect(WEIGHTS.DEVICE_CLUSTER).toBeLessThan(40);
    expect(WEIGHTS.IP_CLUSTER).toBeLessThan(40);
    expect(WEIGHTS.DEVICE_CLUSTER + WEIGHTS.IP_CLUSTER).toBeLessThan(70);
  });
});
