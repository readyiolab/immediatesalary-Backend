/**
 * Cookie-aware CSRF protection (Option 1A).
 * When auth cookies are present on state-changing requests, require Origin or Referer
 * matching the allowlist. Server-to-server / Bearer-only (no auth cookies) may omit Origin.
 */

const AUTH_COOKIE_NAMES = [
  'accessToken',
  'refreshToken',
  'adminAccessToken',
  'adminRefreshToken',
];

function hasAuthCookies(req) {
  const cookies = req.cookies || {};
  return AUTH_COOKIE_NAMES.some((name) => Boolean(cookies[name]));
}

function isWebhookOrCallbackPath(url) {
  const u = url || '';
  return (
    u.includes('/webhook') ||
    u.includes('/autocollect/') ||
    u.includes('/mandate/callback') ||
    u.includes('/payment/easebuzz/') ||
    u.includes('/payment/razorpay/webhook')
  );
}

/**
 * Extract an origin-like string from Origin or Referer for allowlist checks.
 * @returns {string|null}
 */
function resolveRequestOrigin(req) {
  const origin = req.headers?.origin;
  if (origin) return origin;

  const referer = req.headers?.referer || req.headers?.referrer;
  if (!referer) return null;

  try {
    const parsed = new URL(referer);
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return null;
  }
}

/**
 * Decide whether a request should be blocked for CSRF.
 * @param {object} req
 * @param {{ nodeEnv: string, isAllowedOrigin: (origin: string) => boolean }} options
 * @returns {{ blocked: boolean, reason?: string }}
 */
function evaluateCsrf(req, { nodeEnv, isAllowedOrigin }) {
  if (nodeEnv !== 'production') {
    return { blocked: false };
  }

  const method = (req.method || 'GET').toUpperCase();
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
    return { blocked: false };
  }

  const url = req.originalUrl || req.url || '';
  if (isWebhookOrCallbackPath(url)) {
    return { blocked: false };
  }

  const cookieAuth = hasAuthCookies(req);
  const requestOrigin = resolveRequestOrigin(req);

  // No auth cookies: allow missing Origin (server-to-server / Bearer without cookies)
  if (!cookieAuth) {
    if (!requestOrigin) return { blocked: false };
    if (isAllowedOrigin(requestOrigin)) return { blocked: false };
    return { blocked: true, reason: 'invalid origin' };
  }

  // Auth cookies present: Origin or Referer required and must be allowlisted
  if (!requestOrigin) {
    return { blocked: true, reason: 'missing origin' };
  }

  if (!isAllowedOrigin(requestOrigin)) {
    return { blocked: true, reason: 'invalid origin' };
  }

  return { blocked: false };
}

function createCsrfMiddleware({ nodeEnv, isAllowedOrigin }) {
  return function csrfMiddleware(req, res, next) {
    const result = evaluateCsrf(req, { nodeEnv, isAllowedOrigin });
    if (result.blocked) {
      console.warn(
        `[CSRF] Blocked ${req.method} ${req.originalUrl} (${result.reason}) origin=${req.headers.origin || 'none'} referer=${req.headers.referer || 'none'}`
      );
      return res.status(403).json({ status: 0, message: 'Request blocked: invalid origin' });
    }
    return next();
  };
}

module.exports = {
  AUTH_COOKIE_NAMES,
  hasAuthCookies,
  isWebhookOrCallbackPath,
  resolveRequestOrigin,
  evaluateCsrf,
  createCsrfMiddleware,
};
