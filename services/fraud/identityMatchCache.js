/**
 * Selective Redis cache for identity fingerprint → historical LAN refs.
 * DB remains source of truth; Redis failures degrade to uncached MySQL.
 */
const redis = require('../../utils/infra/redis');

const TTL_SECONDS = Math.max(60, parseInt(process.env.FRAUD_IDENTITY_CACHE_TTL || '600', 10) || 600);
const MEMO_TTL_SECONDS = Math.max(5, parseInt(process.env.FRAUD_IDENTITY_MEMO_TTL || '12', 10) || 12);

const stats = {
  hits: 0,
  misses: 0,
  errors: 0,
  invalidations: 0,
};

function typePrefix(idType) {
  const t = String(idType || '').toUpperCase();
  if (t === 'REFERENCE_MOBILE') return 'REFMOBILE';
  return t || 'ID';
}

function peerCacheKey(idType, fingerprint) {
  return `fraud:${typePrefix(idType)}:${fingerprint}`;
}

function memoCacheKey(userId) {
  return `fraud:memo:matches:${userId}`;
}

function toCachePayload(peers) {
  const list = Array.isArray(peers) ? peers : [];
  return {
    peerUserIds: [...new Set(list.map((p) => p.user_id).filter(Boolean))],
    lans: list.slice(0, 40).map((p) => ({
      user_id: p.user_id || null,
      app_id: p.loan_application_id || null,
      lead_id: p.lead_id || null,
      status: p.application_status || null,
      customer_code: p.customer_code || null,
      id_type: p.id_type || null,
      fingerprint: p.fingerprint || null,
      full_name: p.full_name || null,
      rejection_reason: p.rejection_reason || null,
      source: p.source || null,
      observed_at: p.observed_at || null,
      raw_value_masked: p.raw_value_masked || null,
    })),
  };
}

function fromCachePayload(payload, idType, fingerprint) {
  if (!payload || !Array.isArray(payload.lans)) return null;
  return payload.lans.map((p) => ({
    user_id: p.user_id,
    loan_application_id: p.app_id,
    lead_id: p.lead_id,
    application_status: p.status,
    customer_code: p.customer_code,
    id_type: p.id_type || idType,
    fingerprint: p.fingerprint || fingerprint,
    full_name: p.full_name || null,
    rejection_reason: p.rejection_reason || null,
    source: p.source || null,
    observed_at: p.observed_at || null,
    raw_value_masked: p.raw_value_masked || null,
  }));
}

async function getPeers(idType, fingerprint) {
  if (!fingerprint) return null;
  try {
    const raw = await redis.get(peerCacheKey(idType, fingerprint));
    if (raw == null) {
      stats.misses += 1;
      return null;
    }
    stats.hits += 1;
    return fromCachePayload(raw, idType, fingerprint);
  } catch {
    stats.errors += 1;
    return null;
  }
}

async function setPeers(idType, fingerprint, peers) {
  if (!fingerprint) return;
  try {
    await redis.set(peerCacheKey(idType, fingerprint), toCachePayload(peers), { ex: TTL_SECONDS });
  } catch {
    stats.errors += 1;
  }
}

async function invalidate(idType, fingerprint) {
  if (!fingerprint) return;
  try {
    await redis.del(peerCacheKey(idType, fingerprint));
    stats.invalidations += 1;
  } catch {
    stats.errors += 1;
  }
}

async function invalidateMany(pairs) {
  const keys = (pairs || [])
    .filter((p) => p?.fingerprint)
    .map((p) => peerCacheKey(p.idType || p.id_type, p.fingerprint));
  if (!keys.length) return;
  try {
    await redis.del(...keys);
    stats.invalidations += keys.length;
  } catch {
    stats.errors += 1;
  }
}

async function getMemoMatches(userId) {
  if (!userId) return null;
  try {
    const raw = await redis.get(memoCacheKey(userId));
    if (raw == null) return null;
    stats.hits += 1;
    return raw;
  } catch {
    stats.errors += 1;
    return null;
  }
}

async function setMemoMatches(userId, matches) {
  if (!userId) return;
  try {
    await redis.set(memoCacheKey(userId), matches, { ex: MEMO_TTL_SECONDS });
  } catch {
    stats.errors += 1;
  }
}

async function invalidateMemo(userId) {
  if (!userId) return;
  try {
    await redis.del(memoCacheKey(userId));
  } catch {
    stats.errors += 1;
  }
}

function getStats() {
  return { ...stats, ttlSeconds: TTL_SECONDS, memoTtlSeconds: MEMO_TTL_SECONDS };
}

function resetStats() {
  stats.hits = 0;
  stats.misses = 0;
  stats.errors = 0;
  stats.invalidations = 0;
}

module.exports = {
  peerCacheKey,
  getPeers,
  setPeers,
  invalidate,
  invalidateMany,
  getMemoMatches,
  setMemoMatches,
  invalidateMemo,
  getStats,
  resetStats,
  TTL_SECONDS,
  MEMO_TTL_SECONDS,
};
