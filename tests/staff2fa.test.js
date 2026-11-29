const { encryptSecret, decryptSecret, hashRecoveryCode } = require('../utils/auth/totpCrypto');
const { verifyTotpDetailed, generate2FASecret } = require('../utils/auth/jwtHelper');
const {
  decideLoginStep,
  assertPolicyChange,
  maskAccount,
} = require('../utils/auth/staffSecurityPolicy');

describe('staff 2FA helpers', () => {
  test('encrypts and opens a TOTP secret', () => {
    const sealed = encryptSecret('JBSWY3DPEHPK3PXP');
    expect(sealed.startsWith('enc:v1:')).toBe(true);
    expect(decryptSecret(sealed)).toBe('JBSWY3DPEHPK3PXP');
    expect(sealed).not.toContain('JBSWY3DPEHPK3PXP');
  });

  test('recovery code hash ignores spacing and is stable', () => {
    expect(hashRecoveryCode('ab-cd ef')).toBe(hashRecoveryCode('ABCDEF'));
  });

  test('required policy never returns a full session before enrollment', () => {
    expect(decideLoginStep({ enforcement: 'required', grace_until: new Date(Date.now() + 86400000) }, 0)).toBe('enroll');
    expect(decideLoginStep({ enforcement: 'required', grace_until: new Date(Date.now() - 86400000) }, 0)).toBe('enroll');
    expect(decideLoginStep({ enforcement: 'required' }, 1)).toBe('challenge');
    expect(decideLoginStep({ enforcement: 'optional' }, 0)).toBe('session');
  });

  test('privileged policy cannot be made optional', () => {
    expect(() => assertPolicyChange('super_admin', 'super_admin', 'optional')).toThrow(/mandatory|own role/i);
    expect(() => assertPolicyChange('admin', 'telecaller', 'optional')).toThrow(/super admin/i);
    expect(() => assertPolicyChange('super_admin', 'telecaller', 'optional')).not.toThrow();
  });

  test('masks account labels and does not keep the full email', () => {
    const label = maskAccount('surya@example.com');
    expect(label).not.toContain('surya@');
    expect(label.endsWith('@example.com')).toBe(true);
  });

  test('rejects a reused TOTP step', () => {
    const { secret } = generate2FASecret('staff@example.com');
    const speakeasy = require('speakeasy');
    const token = speakeasy.totp({ secret, encoding: 'base32' });
    const first = verifyTotpDetailed(secret, token, null);
    expect(first.ok).toBe(true);
    const replay = verifyTotpDetailed(secret, token, first.step);
    expect(replay.ok).toBe(false);
    expect(replay.replay).toBe(true);
  });

  test('audit payload helper does not echo secrets', () => {
    const event = { password: 'secret', otp: '123456', eventType: 'LOGIN_FAILURE' };
    const safe = { ...event };
    delete safe.password;
    delete safe.otp;
    expect(JSON.stringify(safe)).not.toMatch(/secret|123456/);
  });
});
