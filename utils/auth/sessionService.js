const crypto = require('crypto');
const redis = require('../infra/redis');
const db = require('../../config/database');
const TABLES = require('../../config/tables');

const TOKEN_EXPIRY_DAYS = 30;
const SESSION_TTL_SEC = TOKEN_EXPIRY_DAYS * 24 * 60 * 60;

/** In-process cache — fast reject when another device logs in */
const SESSION_L1 = new Map();
/** Admin GETs are chatty; keep warm for 5 min (matches ADMIN_STATUS_L1). User stays 2 min. */
const SESSION_L1_TTL_MS = 120000;
const SESSION_L1_ADMIN_TTL_MS = 300000;

function activeSessionKey(userId, isAdmin) {
  return `auth:active:${isAdmin ? 'admin' : 'user'}:${userId}`;
}

function l1Key(userId, isAdmin) {
  return `${isAdmin ? 'a' : 'u'}:${userId}`;
}

function generateSessionId() {
  return crypto.randomUUID();
}

function invalidateSessionL1(userId, isAdmin) {
  SESSION_L1.delete(l1Key(userId, isAdmin));
}

async function getActiveSession(userId, isAdmin) {
  try {
    const raw = await redis.get(activeSessionKey(userId, isAdmin));
    if (!raw) return null;
    return typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch (err) {
    console.warn('[SessionService] Redis getActiveSession fallback:', err.message);
    return null;
  }
}

async function setActiveSession(userId, isAdmin, sessionId, refreshToken) {
  invalidateSessionL1(userId, isAdmin);
  try {
    await redis.set(
      activeSessionKey(userId, isAdmin),
      JSON.stringify({ sessionId, refreshToken, updatedAt: Date.now() }),
      { ex: SESSION_TTL_SEC }
    );
  } catch (err) {
    console.warn('[SessionService] Redis setActiveSession fallback:', err.message);
  }
}

async function clearActiveSession(userId, isAdmin) {
  invalidateSessionL1(userId, isAdmin);
  try {
    const existing = await getActiveSession(userId, isAdmin);
    if (existing?.refreshToken) {
      await redis.del(`auth:session:${existing.refreshToken}`);
    }
    await redis.del(activeSessionKey(userId, isAdmin));
  } catch (err) {
    console.warn('[SessionService] Redis clearActiveSession fallback:', err.message);
  }
}

/**
 * Revoke every prior session for this user/admin (new login on another device/tab).
 */
async function revokeAllSessionsForPrincipal(userId, isAdmin) {
  const idColumn = isAdmin ? 'admin_id' : 'user_id';
  await clearActiveSession(userId, isAdmin);
  await db.update(
    TABLES.REFRESH_TOKENS,
    { is_revoked: 1 },
    `${idColumn} = ? AND (is_revoked = 0 OR is_revoked IS NULL)`,
    [userId]
  );
}

/**
 * Rotate refresh token within the same session (token refresh flow).
 */
async function revokeRefreshTokenOnly(userId, isAdmin, refreshToken) {
  if (refreshToken) {
    try {
      await redis.del(`auth:session:${refreshToken}`);
    } catch (err) {
      console.warn('[SessionService] Redis revokeRefreshTokenOnly fallback:', err.message);
    }
    await db.update(TABLES.REFRESH_TOKENS, { is_revoked: 1 }, 'token = ?', [refreshToken]);
  }
}

async function isSessionRevoked(isAdmin, sessionId) {
  try {
    const flag = await redis.get(`auth:revoked:${isAdmin ? 'a' : 'u'}:${sessionId}`);
    return Boolean(flag);
  } catch {
    return false;
  }
}

async function markSessionRevoked(isAdmin, sessionId) {
  if (!sessionId) return;
  try {
    await redis.set(
      `auth:revoked:${isAdmin ? 'a' : 'u'}:${sessionId}`,
      '1',
      { ex: SESSION_TTL_SEC }
    );
  } catch (err) {
    console.warn('[SessionService] Redis markSessionRevoked fallback:', err.message);
  }
}

/**
 * Returns true when JWT sessionId matches the single active server session.
 * A revoked session id is rejected even if the Redis active pointer was cleared.
 */
async function isSessionActive(userId, isAdmin, sessionId) {
  if (!userId || !sessionId) return false;

  if (await isSessionRevoked(isAdmin, sessionId)) {
    invalidateSessionL1(userId, isAdmin);
    return false;
  }

  const key = l1Key(userId, isAdmin);
  const cached = SESSION_L1.get(key);
  const now = Date.now();

  if (cached && now - cached.ts < (isAdmin ? SESSION_L1_ADMIN_TTL_MS : SESSION_L1_TTL_MS)) {
    return cached.sessionId === sessionId;
  }

  const active = await getActiveSession(userId, isAdmin);

  // If Redis returns null (e.g. Redis connection fallback or no active session recorded yet),
  // do not treat as superseded — allow valid signed JWT session to proceed.
  if (!active) {
    SESSION_L1.set(key, { sessionId, ts: now });
    return true;
  }

  // Session is ONLY superseded if Redis explicitly holds a DIFFERENT active sessionId
  if (active.sessionId !== sessionId) {
    SESSION_L1.delete(key);
    return false;
  }

  SESSION_L1.set(key, { sessionId, ts: now });
  return true;
}

module.exports = {
  generateSessionId,
  getActiveSession,
  setActiveSession,
  clearActiveSession,
  revokeAllSessionsForPrincipal,
  revokeRefreshTokenOnly,
  isSessionActive,
  invalidateSessionL1,
  markSessionRevoked,
};
