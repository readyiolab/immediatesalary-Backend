/**
 * Digitap Bank Data / Account Aggregator runtime mode.
 * Reads process.env so it can be required without circular config imports.
 *
 * live  — generateurl / statuscheck / retrievereport against Digitap
 * mock  — local/dev hosted stub only (never production)
 * skip  — production (or misconfigured) path: no AA call, CRIF-only decision
 */
const SAAFE_UAT_VENDORS = new Set([
  'dashboard-aa-preprod',
  'saafe-sandbox',
  'saafe',
]);

function env(name, fallback = '') {
  return String(process.env[name] || fallback);
}

function isProduction(nodeEnv = process.env.NODE_ENV) {
  return String(nodeEnv || '').toLowerCase() === 'production';
}

function isDemoDigitapHost(url = process.env.DIGITAP_BASE_URL) {
  const u = String(url || '').toLowerCase();
  return u.includes('svcdemo') || u.includes('digitap.work');
}

function isUnsafePublicUrl(url) {
  const u = String(url || '').trim().toLowerCase();
  if (!u.startsWith('https://')) return true;
  return (
    u.includes('localhost') ||
    u.includes('127.0.0.1') ||
    u.includes('0.0.0.0') ||
    u.includes('ngrok')
  );
}

function isDigitapAaLive() {
  return getAaLiveDiagnostics().live;
}

/** Bank Data API auth: signature (RSA) or header (Basic client_id:secret). */
function resolveBankAuthMode() {
  const explicit = env('DIGITAP_BANK_AUTH_MODE').toLowerCase();
  if (explicit === 'header' || explicit === 'basic') return 'header';
  if (explicit === 'signature' || explicit === 'rsa') return 'signature';
  if (explicit === 'signature_secret' || explicit === 'secret' || explicit === 'hmac') {
    return 'signature_secret';
  }

  const clientName = env('DIGITAP_BANK_CLIENT_NAME');
  const publicKey = env('DIGITAP_BANK_PUBLIC_KEY_BASE64');
  if (clientName && publicKey) return 'signature';

  const clientId = env('DIGITAP_CLIENT_ID');
  const clientSecret = env('DIGITAP_CLIENT_SECRET');
  if (clientId && clientSecret) return 'header';
  if (env('DIGITAP_BASIC_AUTH_TOKEN')) return 'header';

  return 'signature';
}

function hasHeaderAuthCredentials() {
  if (env('DIGITAP_BASIC_AUTH_TOKEN')) return true;
  return Boolean(env('DIGITAP_CLIENT_ID') && env('DIGITAP_CLIENT_SECRET'));
}

function hasBankAuthCredentials(authMode = resolveBankAuthMode()) {
  if (authMode === 'header' || authMode === 'signature_secret') {
    return hasHeaderAuthCredentials();
  }
  return Boolean(env('DIGITAP_BANK_CLIENT_NAME') && env('DIGITAP_BANK_PUBLIC_KEY_BASE64'));
}

/** Basic auth / client_name identity — CLIENT_ID (Digitap prod uses same creds as CRIF). */
function resolveBankAuthUsername() {
  return env('DIGITAP_CLIENT_ID') || env('DIGITAP_BANK_CLIENT_NAME') || '';
}

/**
 * Why AA is on/off — for admin UI and ops scripts (no secrets in output).
 */
function getAaLiveDiagnostics() {
  const reasons = [];
  const mockMode = env('AA_MOCK_MODE') === 'true';
  const liveFlag = env('DIGITAP_BANK_DATA_LIVE_ENABLED') === 'true';
  const bankAuthMode = resolveBankAuthMode();
  const clientName = env('DIGITAP_BANK_CLIENT_NAME');
  const publicKey = env('DIGITAP_BANK_PUBLIC_KEY_BASE64');
  const clientId = env('DIGITAP_CLIENT_ID');
  const clientSecret = env('DIGITAP_CLIENT_SECRET');

  if (mockMode && liveFlag) {
    reasons.push('AA_MOCK_MODE=true conflicts with DIGITAP_BANK_DATA_LIVE_ENABLED=true — set AA_MOCK_MODE=false');
  }
  if (mockMode) {
    reasons.push('AA_MOCK_MODE=true disables live Account Aggregator');
  }
  if (!liveFlag) {
    reasons.push('DIGITAP_BANK_DATA_LIVE_ENABLED is not true — bank consent is skipped (CRIF-only)');
  }
  if (bankAuthMode === 'signature') {
    if (!clientName) {
      reasons.push('DIGITAP_BANK_CLIENT_NAME is missing (signature auth)');
    }
    if (!publicKey) {
      reasons.push('DIGITAP_BANK_PUBLIC_KEY_BASE64 is missing (signature auth)');
    }
  } else if (bankAuthMode === 'signature_secret') {
    if (!clientId) {
      reasons.push('DIGITAP_CLIENT_ID is missing (signature_secret auth)');
    } else if (!clientSecret) {
      reasons.push('DIGITAP_CLIENT_SECRET is missing (signature_secret auth)');
    }
  } else if (!hasHeaderAuthCredentials()) {
    reasons.push(
      'Header auth missing DIGITAP_BASIC_AUTH_TOKEN or DIGITAP_CLIENT_ID + DIGITAP_CLIENT_SECRET'
    );
  }

  const returnUrl = env('DIGITAP_RETURN_URL');
  if (returnUrl && !returnUrl.includes('aa_status')) {
    reasons.push('DIGITAP_RETURN_URL may be truncated — expected ...?aa_txn=%s&aa_status=%s');
  }

  if (liveFlag && !mockMode) {
    const templateId = env('DIGITAP_AA_CONSENT_TEMPLATE_ID');
    if (templateId) {
      reasons.push(
        `DIGITAP_AA_CONSENT_TEMPLATE_ID=${templateId} is set — Digitap generateurl sample omits template_id`
      );
    }
  }

  const live = !mockMode && liveFlag && hasBankAuthCredentials(bankAuthMode);
  return { live, reasons, mockMode, bankDataLiveEnabled: liveFlag, bankAuthMode };
}

/** Local/dev stub UI only. Production never returns mock hosted links to customers. */
function isDigitapAaMock() {
  if (isProduction()) return false;
  return !isDigitapAaLive();
}

function isSaafeUatVendor(vendor) {
  return SAAFE_UAT_VENDORS.has(String(vendor || '').trim().toLowerCase());
}

/**
 * Production AA vendor. Empty = Digitap client default.
 * SAAFE UAT vendor is rejected in production.
 */
function resolveProductionSafeAaVendor(vendor, { nodeEnv } = {}) {
  const raw = String(vendor || '').trim();
  if (!raw) return '';
  if (isProduction(nodeEnv) && isSaafeUatVendor(raw)) {
    const err = new Error(
      'DIGITAP_AA_VENDOR is a SAAFE UAT value (dashboard-aa-preprod). Do not use it in production.'
    );
    err.code = 'DIGITAP_AA_VENDOR_UAT_IN_PROD';
    throw err;
  }
  return raw;
}

function assertProductionDigitapAaConfig() {
  if (!isProduction()) return;

  if (env('AA_MOCK_MODE') === 'true' && env('DIGITAP_BANK_DATA_LIVE_ENABLED') === 'true') {
    console.error('FATAL: AA_MOCK_MODE=true cannot be combined with DIGITAP_BANK_DATA_LIVE_ENABLED=true in production.');
    process.exit(1);
  }

  if (env('DIGITAP_BANK_DATA_LIVE_ENABLED') !== 'true') {
    console.warn(
      '[DigitapAA] Not live yet — bank consent is skipped until production keys arrive. Set DIGITAP_BANK_DATA_LIVE_ENABLED=true with signature creds (client_name + RSA key) or header auth (DIGITAP_CLIENT_ID + DIGITAP_CLIENT_SECRET).'
    );
    return;
  }

  const baseUrl = env('DIGITAP_BASE_URL', 'https://svc.digitap.ai');
  if (isDemoDigitapHost(baseUrl)) {
    console.error('FATAL: DIGITAP_BASE_URL is DEMO/UAT (svcdemo / digitap.work). Production must use https://svc.digitap.ai');
    process.exit(1);
  }

  if (isSaafeUatVendor(env('DIGITAP_AA_VENDOR'))) {
    console.error('FATAL: DIGITAP_AA_VENDOR=dashboard-aa-preprod is SAAFE UAT only. Leave empty or set the production AA vendor Digitap assigned.');
    process.exit(1);
  }

  const callback =
    env('DIGITAP_CALLBACK_URL') ||
    `${env('API_PUBLIC_URL', 'https://api.lendigomicrocare.com')}/api/v1/credit-decision/aa/webhook`;
  if (isUnsafePublicUrl(callback)) {
    console.error(
      'FATAL: DIGITAP_CALLBACK_URL must be public HTTPS (not localhost/ngrok). Expected https://api.lendigomicrocare.com/api/v1/credit-decision/aa/webhook'
    );
    process.exit(1);
  }

  const returnUrl = env('DIGITAP_RETURN_URL') || env('FRONTEND_URL');
  if (returnUrl && isUnsafePublicUrl(returnUrl)) {
    console.error(
      'FATAL: DIGITAP_RETURN_URL must be public HTTPS. Expected https://loan.lendigomicrocare.com/admin/applications'
    );
    process.exit(1);
  }
}

module.exports = {
  SAAFE_UAT_VENDORS,
  isProduction,
  isDemoDigitapHost,
  isUnsafePublicUrl,
  isDigitapAaLive,
  resolveBankAuthMode,
  resolveBankAuthUsername,
  hasBankAuthCredentials,
  getAaLiveDiagnostics,
  isDigitapAaMock,
  isSaafeUatVendor,
  resolveProductionSafeAaVendor,
  assertProductionDigitapAaConfig,
};
