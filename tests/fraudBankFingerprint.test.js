const {
  bankFingerprint,
  fingerprintsMatch,
  normalizeAccountNumber,
  normalizeIfsc,
} = require('../utils/fraud/bankFingerprint');

describe('bankFingerprint', () => {
  test('normalizes IFSC and account and hashes stably', () => {
    const a = bankFingerprint({ account_number: '123456789012', ifsc_code: 'hdfc0001234' });
    const b = bankFingerprint({ accountNumber: ' 1234 5678 9012 ', ifsc: 'HDFC0001234' });
    expect(a).toBeTruthy();
    expect(a).toHaveLength(64);
    expect(a).toBe(b);
    expect(fingerprintsMatch(a, b)).toBe(true);
  });

  test('rejects incomplete bank', () => {
    expect(bankFingerprint({ account_number: '123', ifsc_code: 'HDFC0001234' })).toBeNull();
    expect(bankFingerprint({})).toBeNull();
  });

  test('normalize helpers', () => {
    expect(normalizeAccountNumber('12 34-56')).toBe('123456');
    expect(normalizeIfsc(' hdfc0001234 ')).toBe('HDFC0001234');
  });
});
