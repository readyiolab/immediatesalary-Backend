const {
  isDemoDigitapHost,
  isUnsafePublicUrl,
  isSaafeUatVendor,
  resolveProductionSafeAaVendor,
  resolveBankAuthMode,
  hasBankAuthCredentials,
  getAaLiveDiagnostics,
  isDigitapAaLive,
} = require('../services/digitap/digitapAaMode');
const { buildGeneratePayload } = require('../services/account-aggregator/digitapBankDataService');

describe('digitapAaMode — production guards', () => {
  test('demo hosts are detected', () => {
    expect(isDemoDigitapHost('https://svcdemo.digitap.work')).toBe(true);
    expect(isDemoDigitapHost('https://svc.digitap.ai')).toBe(false);
  });

  test('localhost/ngrok callbacks are unsafe for production', () => {
    expect(isUnsafePublicUrl('http://localhost:5000/api/v1/credit-decision/aa/webhook')).toBe(true);
    expect(isUnsafePublicUrl('https://abc.ngrok-free.app/api/v1/credit-decision/aa/webhook')).toBe(true);
    expect(
      isUnsafePublicUrl('https://api.lendigomicrocare.com/api/v1/credit-decision/aa/webhook')
    ).toBe(false);
  });

  test('SAAFE UAT vendor is rejected in production', () => {
    expect(isSaafeUatVendor('dashboard-aa-preprod')).toBe(true);
    expect(() =>
      resolveProductionSafeAaVendor('dashboard-aa-preprod', { nodeEnv: 'production' })
    ).toThrow(/SAAFE UAT/);
    expect(resolveProductionSafeAaVendor('anumati', { nodeEnv: 'production' })).toBe('anumati');
    expect(resolveProductionSafeAaVendor('', { nodeEnv: 'production' })).toBe('');
  });

  test('buildGeneratePayload still accepts SAAFE vendor in non-production', () => {
    if (process.env.NODE_ENV === 'production') return;
    const payload = buildGeneratePayload({
      clientRefNum: 'prod-check',
      mobile: '9876543210',
      callbackUrl: 'https://api.lendigomicrocare.com/api/v1/credit-decision/aa/webhook',
      returnUrl: 'https://loan.lendigomicrocare.com/admin/applications',
      aaVendor: 'dashboard-aa-preprod',
    });
    expect(payload.destination).toBe('accountaggregator');
    expect(payload.aa_vendor).toBe('dashboard-aa-preprod');
  });

  test('getAaLiveDiagnostics flags mock mode and missing keys', () => {
    const prev = {
      AA_MOCK_MODE: process.env.AA_MOCK_MODE,
      DIGITAP_BANK_DATA_LIVE_ENABLED: process.env.DIGITAP_BANK_DATA_LIVE_ENABLED,
      DIGITAP_BANK_CLIENT_NAME: process.env.DIGITAP_BANK_CLIENT_NAME,
      DIGITAP_BANK_PUBLIC_KEY_BASE64: process.env.DIGITAP_BANK_PUBLIC_KEY_BASE64,
      DIGITAP_BANK_AUTH_MODE: process.env.DIGITAP_BANK_AUTH_MODE,
      DIGITAP_CLIENT_ID: process.env.DIGITAP_CLIENT_ID,
      DIGITAP_CLIENT_SECRET: process.env.DIGITAP_CLIENT_SECRET,
    };
    process.env.AA_MOCK_MODE = 'true';
    process.env.DIGITAP_BANK_DATA_LIVE_ENABLED = 'true';
    delete process.env.DIGITAP_BANK_CLIENT_NAME;
    delete process.env.DIGITAP_BANK_PUBLIC_KEY_BASE64;
    delete process.env.DIGITAP_CLIENT_ID;
    delete process.env.DIGITAP_CLIENT_SECRET;
    process.env.DIGITAP_BANK_AUTH_MODE = 'signature';
    const diag = getAaLiveDiagnostics();
    expect(diag.live).toBe(false);
    expect(diag.reasons.some((r) => r.includes('AA_MOCK_MODE'))).toBe(true);
    expect(isDigitapAaLive()).toBe(false);
    Object.assign(process.env, prev);
  });

  test('resolveBankAuthMode prefers signature when RSA keys present', () => {
    const prev = {
      DIGITAP_BANK_AUTH_MODE: process.env.DIGITAP_BANK_AUTH_MODE,
      DIGITAP_BANK_CLIENT_NAME: process.env.DIGITAP_BANK_CLIENT_NAME,
      DIGITAP_BANK_PUBLIC_KEY_BASE64: process.env.DIGITAP_BANK_PUBLIC_KEY_BASE64,
      DIGITAP_CLIENT_ID: process.env.DIGITAP_CLIENT_ID,
      DIGITAP_CLIENT_SECRET: process.env.DIGITAP_CLIENT_SECRET,
    };
    process.env.DIGITAP_BANK_CLIENT_NAME = 'client_test';
    process.env.DIGITAP_BANK_PUBLIC_KEY_BASE64 = 'cHVibGljS2V5';
    process.env.DIGITAP_CLIENT_ID = '123';
    process.env.DIGITAP_CLIENT_SECRET = 'secret';
    delete process.env.DIGITAP_BANK_AUTH_MODE;
    expect(resolveBankAuthMode()).toBe('signature');
    Object.assign(process.env, prev);
  });

  test('resolveBankAuthMode uses header when only client id/secret present', () => {
    const prev = {
      DIGITAP_BANK_AUTH_MODE: process.env.DIGITAP_BANK_AUTH_MODE,
      DIGITAP_BANK_CLIENT_NAME: process.env.DIGITAP_BANK_CLIENT_NAME,
      DIGITAP_BANK_PUBLIC_KEY_BASE64: process.env.DIGITAP_BANK_PUBLIC_KEY_BASE64,
      DIGITAP_CLIENT_ID: process.env.DIGITAP_CLIENT_ID,
      DIGITAP_CLIENT_SECRET: process.env.DIGITAP_CLIENT_SECRET,
    };
    delete process.env.DIGITAP_BANK_AUTH_MODE;
    delete process.env.DIGITAP_BANK_CLIENT_NAME;
    delete process.env.DIGITAP_BANK_PUBLIC_KEY_BASE64;
    process.env.DIGITAP_CLIENT_ID = 'prod-client-id';
    process.env.DIGITAP_CLIENT_SECRET = 'prod-secret';
    expect(resolveBankAuthMode()).toBe('header');
    expect(hasBankAuthCredentials('header')).toBe(true);
    const diag = getAaLiveDiagnostics();
    expect(diag.bankAuthMode).toBe('header');
    Object.assign(process.env, prev);
  });

  test('buildGeneratePayload uses consent_request for header auth (Digitap prod sample)', () => {
    const prev = {
      DIGITAP_BANK_AUTH_MODE: process.env.DIGITAP_BANK_AUTH_MODE,
      DIGITAP_BANK_CLIENT_NAME: process.env.DIGITAP_BANK_CLIENT_NAME,
      DIGITAP_BANK_PUBLIC_KEY_BASE64: process.env.DIGITAP_BANK_PUBLIC_KEY_BASE64,
      DIGITAP_CLIENT_ID: process.env.DIGITAP_CLIENT_ID,
      DIGITAP_BANK_CONSENT_INCLUDE_PURPOSE: process.env.DIGITAP_BANK_CONSENT_INCLUDE_PURPOSE,
      DIGITAP_BASE_URL: process.env.DIGITAP_BASE_URL,
      DIGITAP_AA_CONSENT_TEMPLATE_ID: process.env.DIGITAP_AA_CONSENT_TEMPLATE_ID,
    };
    process.env.DIGITAP_BANK_AUTH_MODE = 'header';
    process.env.DIGITAP_CLIENT_ID = 'prod-client-id';
    process.env.DIGITAP_CLIENT_SECRET = 'prod-secret';
    delete process.env.DIGITAP_BANK_CLIENT_NAME;
    delete process.env.DIGITAP_BANK_PUBLIC_KEY_BASE64;
    delete process.env.DIGITAP_BANK_CONSENT_INCLUDE_PURPOSE;
    process.env.DIGITAP_BASE_URL = 'https://svc.digitap.ai';
    delete process.env.DIGITAP_AA_CONSENT_TEMPLATE_ID;
    const payload = buildGeneratePayload({
      clientRefNum: 'hdr-1',
      mobile: '9876543210',
      callbackUrl: 'https://api.example.com/webhook',
      returnUrl: 'https://loan.example.com/dashboard?aa_txn=%s&aa_status=%s',
    });
    expect(payload.client_name).toBeUndefined();
    expect(payload.start_month).toBeUndefined();
    expect(payload.end_month).toBeUndefined();
    expect(payload.aa_fetch_type).toBeUndefined();
    expect(payload.institution_id).toBeUndefined();
    expect(payload.consent_request).toHaveLength(1);
    expect(payload.consent_request[0].fetch_type).toBe('ONETIME');
    expect(payload.consent_request[0].fi_types).toEqual(['DEPOSIT']);
    expect(payload.consent_request[0].template_id).toBeUndefined();
    expect(payload.consent_request[0].purpose).toBeUndefined();
    expect(payload.destination).toBe('accountaggregator');
    Object.assign(process.env, prev);
  });
});
