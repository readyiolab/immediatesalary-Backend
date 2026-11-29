/**
 * Resolve auth cookies when migrating from shared accessToken/refreshToken
 * to separate customer vs admin cookie names.
 */
const jwt = require('jsonwebtoken');
const { jwtSecret } = require('../../config/dotenvConfig');
const {
  getAccessTokenFromCookie,
  getRefreshTokenFromCookie,
  getAdminAccessTokenFromCookie,
  getAdminRefreshTokenFromCookie,
} = require('./cookieHelper');

function decodeTokenSafe(token) {
  if (!token) return null;
  try {
    return jwt.verify(token, jwtSecret);
  } catch {
    return null;
  }
}

function resolveAdminAccessToken(req) {
  const direct = getAdminAccessTokenFromCookie(req);
  if (direct) return direct;

  const legacy = getAccessTokenFromCookie(req);
  if (legacy && decodeTokenSafe(legacy)?.isAdmin) {
    return legacy;
  }
  return null;
}

function resolveAdminRefreshToken(req) {
  const direct = getAdminRefreshTokenFromCookie(req);
  if (direct) return direct;

  const legacy = getRefreshTokenFromCookie(req);
  if (legacy && decodeTokenSafe(legacy)?.isAdmin) {
    return legacy;
  }
  return null;
}

function resolveCustomerAccessToken(req) {
  const token = getAccessTokenFromCookie(req);
  if (!token) return null;
  const decoded = decodeTokenSafe(token);
  if (decoded?.isAdmin) return null;
  return token;
}

function resolveCustomerRefreshToken(req) {
  const token = getRefreshTokenFromCookie(req);
  if (!token) return null;
  const decoded = decodeTokenSafe(token);
  if (decoded?.isAdmin) return null;
  return token;
}

module.exports = {
  resolveAdminAccessToken,
  resolveAdminRefreshToken,
  resolveCustomerAccessToken,
  resolveCustomerRefreshToken,
  decodeTokenSafe,
};
