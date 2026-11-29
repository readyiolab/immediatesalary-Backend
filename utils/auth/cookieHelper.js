/**
 * Cookie Helper Utility
 * Handles setting and clearing HTTP-only, secure cookies
 *
 * Production: frontend (loan.*) and API (api.*) are different origins.
 * Use parent domain + SameSite=None so browsers accept/store cookies on login
 * and send them on credentialed fetch (/auth/me) after page refresh.
 */

const { nodeEnv, jwtExpiresIn } = require('../../config/dotenvConfig');

const REFRESH_COOKIE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const DEFAULT_ACCESS_COOKIE_MAX_AGE_MS = 15 * 60 * 1000;

/**
 * Parse jwt-style durations (e.g. 15m, 10m, 1h, 7d) into milliseconds.
 */
function parseDurationToMs(value, fallbackMs = DEFAULT_ACCESS_COOKIE_MAX_AGE_MS) {
  if (value == null || value === '') return fallbackMs;
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value > 0 ? value : fallbackMs;
  }

  const raw = String(value).trim();
  const match = /^(\d+)\s*([smhd])$/i.exec(raw);
  if (!match) return fallbackMs;

  const amount = parseInt(match[1], 10);
  const unit = match[2].toLowerCase();
  const multipliers = {
    s: 1000,
    m: 60 * 1000,
    h: 60 * 60 * 1000,
    d: 24 * 60 * 60 * 1000,
  };

  return amount * multipliers[unit];
}

function resolveCookieDomain() {
  if (nodeEnv !== 'production') return undefined;

  const explicit = (process.env.COOKIE_DOMAIN || '').trim();
  if (explicit) {
    if (explicit.startsWith('.')) return explicit;
    const parts = explicit.split('.');
    if (parts.length >= 2) return `.${parts.slice(-2).join('.')}`;
    return explicit;
  }

  const front = process.env.FRONTEND_URL || process.env.APP_URL;
  if (front) {
    try {
      const host = new URL(front).hostname;
      if (host === 'localhost' || host === '127.0.0.1') return undefined;
      const parts = host.split('.');
      if (parts.length >= 2) return `.${parts.slice(-2).join('.')}`;
    } catch {
      /* ignore */
    }
  }

  return undefined;
}

function resolveSameSite(domain) {
  if (nodeEnv !== 'production') return 'lax';
  // SPA on loan.* calling api.* — SameSite=None is required for reliable cookie storage
  return domain ? 'none' : 'lax';
}

const getCookieOptions = () => {
  const isProduction = nodeEnv === 'production';
  const domain = resolveCookieDomain();
  const sameSite = resolveSameSite(domain);

  const options = {
    httpOnly: true,
    secure: isProduction,
    sameSite,
    maxAge: parseDurationToMs(jwtExpiresIn, DEFAULT_ACCESS_COOKIE_MAX_AGE_MS),
    path: '/',
  };

  if (domain) {
    options.domain = domain;
  }

  return options;
};

const getRefreshCookieOptions = () => {
  const options = getCookieOptions();
  return {
    ...options,
    maxAge: REFRESH_COOKIE_MAX_AGE_MS,
  };
};

const setAccessTokenCookie = (res, token) => {
  res.cookie('accessToken', token, getCookieOptions());
};

const setRefreshTokenCookie = (res, token) => {
  res.cookie('refreshToken', token, getRefreshCookieOptions());
};

const setAuthCookies = (res, accessToken, refreshToken) => {
  setAccessTokenCookie(res, accessToken);
  if (refreshToken) {
    setRefreshTokenCookie(res, refreshToken);
  }
};

const getClearCookieOptions = () => {
  const options = getCookieOptions();
  const { maxAge, expires, ...clearOptions } = options;
  return clearOptions;
};

const clearAccessTokenCookie = (res) => {
  res.clearCookie('accessToken', getClearCookieOptions());
};

const clearRefreshTokenCookie = (res) => {
  res.clearCookie('refreshToken', getClearCookieOptions());
};

const clearAuthCookies = (res) => {
  clearAccessTokenCookie(res);
  clearRefreshTokenCookie(res);
};

const getAccessTokenFromCookie = (req) => req.cookies?.accessToken || null;

const getRefreshTokenFromCookie = (req) => req.cookies?.refreshToken || null;

// Admin session — separate names so customer + admin logins on loan.* do not clash
const setAdminAccessTokenCookie = (res, token) => {
  res.cookie('adminAccessToken', token, getCookieOptions());
};

const setAdminRefreshTokenCookie = (res, token) => {
  res.cookie('adminRefreshToken', token, getRefreshCookieOptions());
};

const setAdminAuthCookies = (res, accessToken, refreshToken) => {
  setAdminAccessTokenCookie(res, accessToken);
  if (refreshToken) {
    setAdminRefreshTokenCookie(res, refreshToken);
  }
};

const clearAdminAccessTokenCookie = (res) => {
  res.clearCookie('adminAccessToken', getClearCookieOptions());
};

const clearAdminRefreshTokenCookie = (res) => {
  res.clearCookie('adminRefreshToken', getClearCookieOptions());
};

const clearAdminAuthCookies = (res) => {
  clearAdminAccessTokenCookie(res);
  clearAdminRefreshTokenCookie(res);
};

const getAdminAccessTokenFromCookie = (req) => req.cookies?.adminAccessToken || null;

const getAdminRefreshTokenFromCookie = (req) => req.cookies?.adminRefreshToken || null;

module.exports = {
  setAccessTokenCookie,
  setRefreshTokenCookie,
  setAuthCookies,
  clearAccessTokenCookie,
  clearRefreshTokenCookie,
  clearAuthCookies,
  getAccessTokenFromCookie,
  getRefreshTokenFromCookie,
  setAdminAccessTokenCookie,
  setAdminRefreshTokenCookie,
  setAdminAuthCookies,
  clearAdminAccessTokenCookie,
  clearAdminRefreshTokenCookie,
  clearAdminAuthCookies,
  getAdminAccessTokenFromCookie,
  getAdminRefreshTokenFromCookie,
  resolveCookieDomain,
};
