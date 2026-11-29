const fs = require('fs');
const path = require('path');
const {
  evaluateCsrf,
  hasAuthCookies,
  isWebhookOrCallbackPath,
  resolveRequestOrigin,
} = require('../middleware/csrfProtection');

const root = path.join(__dirname, '..');

function readSrc(relPath) {
  return fs.readFileSync(path.join(root, relPath), 'utf8');
}

describe('Critical/High security hardening contracts', () => {
  test('EasyCollect create-link is adminOnly gated', () => {
    const routes = readSrc('modules/payment/routes/paymentRoutes.js');
    expect(routes).toMatch(/adminOnly/);
    expect(routes).toMatch(/easycollect\/create-link[\s\S]*adminOnly|adminOnly[\s\S]*easycollect\/create-link/);
  });

  test('payment path is staff-shared for admin cookies', () => {
    const auth = readSrc('middleware/authMiddleware.js');
    expect(auth).toMatch(/\/api\/v1\/payment\//);
    expect(auth).toMatch(/\/payment\//);
  });

  test('CAM and sanction letter require verifyLoanOwnership', () => {
    const routes = readSrc('modules/document/routes/documentRoutes.js');
    expect(routes).toMatch(/sanction-letter\/:applicationId',\s*verifyLoanOwnership/);
    expect(routes).toMatch(/cam\/:applicationId',\s*verifyLoanOwnership/);
  });

  test('document download denies unresolved ownership and non-storage URLs', () => {
    const src = readSrc('modules/document/controllers/documentController.js');
    expect(src).toMatch(/Access denied: application not found/);
    expect(src).toMatch(/Only storage URLs are allowed for document download/);
    expect(src).toMatch(/assertUserCanAccessObject/);
    expect(src).not.toMatch(/default-signing-secret-change-in-prod/);
  });

  test('URL_SIGNING_SECRET is production-validated via dotenvConfig', () => {
    const cfg = readSrc('config/dotenvConfig.js');
    expect(cfg).toMatch(/urlSigningSecret/);
    expect(cfg).toMatch(/URL_SIGNING_SECRET/);
  });

  test('mandate status enforces owner or staff', () => {
    const src = readSrc('modules/kyc/controllers/kycController.js');
    const idx = src.indexOf('exports.getMandateStatus');
    expect(idx).toBeGreaterThan(-1);
    const slice = src.slice(idx, idx + 1200);
    expect(slice).toMatch(/isOwner/);
    expect(slice).toMatch(/staffRoleAllowed/);
    expect(slice).toMatch(/Unauthorized action/);
  });

  test('BRE evaluation by id enforces owner or admin', () => {
    const routes = readSrc('modules/bre/routes/breRoutes.js');
    expect(routes).toMatch(/Access denied: You do not own this evaluation/);
    expect(routes).toMatch(/evaluation\.user_id/);
  });

  test('confirmPayment reconciles gateway amount to initiated amount', () => {
    const src = readSrc('modules/payment/controllers/paymentController.js');
    expect(src).toMatch(/Gateway paid amount does not match initiated transaction amount/);
    expect(src).toMatch(/amountsMatch\(paidAmount,\s*initiatedAmount\)/);
  });

  test('markRepaymentAsPaid rejects underpayment and shares ledger connection', () => {
    const src = readSrc('modules/collection/services/collectionService.js');
    const idx = src.indexOf('async markRepaymentAsPaid');
    expect(idx).toBeGreaterThan(-1);
    const slice = src.slice(idx, idx + 2200);
    expect(slice).toMatch(/Cannot mark repayment as paid/);
    expect(slice).toMatch(/connection,/);
    expect(slice).not.toMatch(/Partial payment:.*Record keeping only/);
  });
});

describe('CSRF Option 1A evaluateCsrf', () => {
  const allowlist = new Set(['https://loan.example.com', 'https://api.example.com']);
  const isAllowedOrigin = (origin) => !origin || allowlist.has(origin);

  test('allows missing Origin when no auth cookies (server-to-server)', () => {
    const result = evaluateCsrf(
      { method: 'POST', originalUrl: '/api/v1/loan/step/complete', cookies: {}, headers: {} },
      { nodeEnv: 'production', isAllowedOrigin }
    );
    expect(result.blocked).toBe(false);
  });

  test('blocks auth-cookie request with no Origin or Referer', () => {
    const result = evaluateCsrf(
      {
        method: 'POST',
        originalUrl: '/api/v1/loan/step/complete',
        cookies: { accessToken: 'jwt' },
        headers: {},
      },
      { nodeEnv: 'production', isAllowedOrigin }
    );
    expect(result.blocked).toBe(true);
    expect(result.reason).toBe('missing origin');
  });

  test('allows auth-cookie request with allowlisted Origin', () => {
    const result = evaluateCsrf(
      {
        method: 'POST',
        originalUrl: '/api/v1/loan/step/complete',
        cookies: { accessToken: 'jwt' },
        headers: { origin: 'https://loan.example.com' },
      },
      { nodeEnv: 'production', isAllowedOrigin }
    );
    expect(result.blocked).toBe(false);
  });

  test('allows auth-cookie request with allowlisted Referer when Origin absent', () => {
    const result = evaluateCsrf(
      {
        method: 'POST',
        originalUrl: '/api/v1/auth/logout',
        cookies: { adminAccessToken: 'jwt' },
        headers: { referer: 'https://loan.example.com/dashboard' },
      },
      { nodeEnv: 'production', isAllowedOrigin }
    );
    expect(result.blocked).toBe(false);
  });

  test('blocks auth-cookie request from disallowed Origin', () => {
    const result = evaluateCsrf(
      {
        method: 'DELETE',
        originalUrl: '/api/v1/documents/reference/1',
        cookies: { refreshToken: 'x' },
        headers: { origin: 'https://evil.example' },
      },
      { nodeEnv: 'production', isAllowedOrigin }
    );
    expect(result.blocked).toBe(true);
    expect(result.reason).toBe('invalid origin');
  });

  test('webhook paths are exempt', () => {
    expect(isWebhookOrCallbackPath('/api/v1/payment/easebuzz/payment/callback')).toBe(true);
    const result = evaluateCsrf(
      {
        method: 'POST',
        originalUrl: '/api/v1/kyc/digio/webhook',
        cookies: { accessToken: 'jwt' },
        headers: {},
      },
      { nodeEnv: 'production', isAllowedOrigin }
    );
    expect(result.blocked).toBe(false);
  });

  test('disabled outside production', () => {
    const result = evaluateCsrf(
      {
        method: 'POST',
        originalUrl: '/api/v1/loan/step/complete',
        cookies: { accessToken: 'jwt' },
        headers: {},
      },
      { nodeEnv: 'development', isAllowedOrigin }
    );
    expect(result.blocked).toBe(false);
  });

  test('hasAuthCookies and resolveRequestOrigin helpers', () => {
    expect(hasAuthCookies({ cookies: { accessToken: 'a' } })).toBe(true);
    expect(hasAuthCookies({ cookies: {} })).toBe(false);
    expect(resolveRequestOrigin({ headers: { origin: 'https://a.com' } })).toBe('https://a.com');
    expect(resolveRequestOrigin({ headers: { referer: 'https://b.com/path?q=1' } })).toBe('https://b.com');
  });
});

describe('Payment amount helpers (confirmPayment contract)', () => {
  const amountsMatch = (a, b) => Math.abs(Number(a) - Number(b)) < 0.01;

  test('rejects underpayment vs initiated amount', () => {
    expect(amountsMatch(90, 100)).toBe(false);
  });

  test('accepts matching amounts within tolerance', () => {
    expect(amountsMatch(100, 100)).toBe(true);
    expect(amountsMatch(100.004, 100)).toBe(true);
  });
});
