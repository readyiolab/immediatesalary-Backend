const redis = require('../../../../utils/infra/redis');
const redisClient = require('../../../../utils/infra/redisClient');

/** Shared application-detail cache (lean bootstrap v2 — all admins share per app id) */
const APP_DETAIL_L1 = new Map();
// Redis pub/sub invalidates this L1 entry on writes; 30s covers read-heavy tab switches.
const APP_DETAIL_TTL_MS = 30000;
const APP_DETAIL_REDIS_TTL_SEC = 60;
const APP_DETAIL_CACHE_VERSION = 'v5';

const STATUS_COUNTS_L1 = new Map();
// Status badges ignore list filters; longer TTL avoids regrouping the loan table on every list refresh.
// Writes still clear this via clearStatusCounts / applyLocalInvalidation.
const STATUS_COUNTS_TTL_MS = 180000;

const ROLE_VIEW_STATUSES_L1 = new Map();
// Role view statuses change rarely; pub/sub still drops this entry on role edits.
const ROLE_VIEW_STATUSES_TTL_MS = 60000;

const ROLE_CODES_L1 = new Map();
// Role codes change rarely; pub/sub still drops this entry on role edits.
const ROLE_CODES_TTL_MS = 60000;

const CACHE_INVALIDATION_CHANNEL = 'app:cache:invalidation';

let subClient = null;

function applyLocalInvalidation(payload) {
  if (!payload || !payload.action) return;

  switch (payload.action) {
    case 'clearDetail': {
      if (payload.key) APP_DETAIL_L1.delete(payload.key);
      if (payload.legacyKey) APP_DETAIL_L1.delete(payload.legacyKey);
      break;
    }
    case 'clearStatusCounts': {
      _localClearStatusCounts(payload.adminIds);
      break;
    }
    case 'clearRoleStatuses': {
      ROLE_VIEW_STATUSES_L1.clear();
      break;
    }
    case 'clearAll': {
      APP_DETAIL_L1.clear();
      STATUS_COUNTS_L1.clear();
      ROLE_VIEW_STATUSES_L1.clear();
      break;
    }
    default:
      break;
  }
}

function initCachePubSub() {
  if (subClient) return subClient;
  try {
    subClient = redisClient.duplicate();
    subClient.on('error', (err) => {
      // Catch subscriber connection errors gracefully
      console.warn('[CachePubSub] Subscriber error:', err.message);
    });

    subClient.subscribe(CACHE_INVALIDATION_CHANNEL, (err) => {
      if (err) {
        console.warn('[CachePubSub] Subscription failed:', err.message);
      }
    });

    subClient.on('message', (channel, message) => {
      if (channel !== CACHE_INVALIDATION_CHANNEL) return;
      try {
        const payload = JSON.parse(message);
        applyLocalInvalidation(payload);
      } catch (parseErr) {
        console.warn('[CachePubSub] Malformed invalidation message:', parseErr.message);
      }
    });
    return subClient;
  } catch (err) {
    console.warn('[CachePubSub] Failed to initialize pub/sub subscriber:', err.message);
    return null;
  }
}

// Auto-initialize pub/sub listener
initCachePubSub();

function publishInvalidation(payload) {
  try {
    redisClient.publish(CACHE_INVALIDATION_CHANNEL, JSON.stringify(payload)).catch(() => {});
  } catch {
    // Ignore publish failures
  }
}

function appDetailCacheKey(applicationId) {
  return `app-detail:${APP_DETAIL_CACHE_VERSION}:${applicationId}`;
}

function clearApplicationDetailCache(applicationId) {
  if (!applicationId) return;
  const key = appDetailCacheKey(applicationId);
  const legacy = `app-detail:${applicationId}`;

  // 1. Delete from local L1
  APP_DETAIL_L1.delete(key);
  APP_DETAIL_L1.delete(legacy);

  // 2. Delete from shared Redis. Lead/LAN resolution and credit reports stay cached:
  // a label change does not change the application's id.
  redis.del(key).catch(() => {});
  redis.del(legacy).catch(() => {});

  // 3. Broadcast invalidation to all PM2 cluster workers
  publishInvalidation({
    action: 'clearDetail',
    applicationId,
    key,
    legacyKey: legacy,
  });
}

function _localClearStatusCounts(adminIds = []) {
  const ids = new Set(
    (adminIds || []).map((id) => Number(id)).filter((id) => Number.isFinite(id) && id > 0)
  );
  if (!ids.size) {
    STATUS_COUNTS_L1.clear();
    return;
  }
  for (const key of STATUS_COUNTS_L1.keys()) {
    for (const id of ids) {
      if (key.endsWith(`:${id}`)) {
        STATUS_COUNTS_L1.delete(key);
        break;
      }
    }
  }
}

function clearStatusCountsForAdmins(adminIds = []) {
  _localClearStatusCounts(adminIds);
  publishInvalidation({
    action: 'clearStatusCounts',
    adminIds,
  });
}

module.exports = {
  APP_DETAIL_L1,
  APP_DETAIL_TTL_MS,
  APP_DETAIL_REDIS_TTL_SEC,
  APP_DETAIL_CACHE_VERSION,
  STATUS_COUNTS_L1,
  STATUS_COUNTS_TTL_MS,
  ROLE_VIEW_STATUSES_L1,
  ROLE_VIEW_STATUSES_TTL_MS,
  ROLE_CODES_L1,
  ROLE_CODES_TTL_MS,
  CACHE_INVALIDATION_CHANNEL,
  appDetailCacheKey,
  clearApplicationDetailCache,
  clearStatusCountsForAdmins,
  applyLocalInvalidation,
  publishInvalidation,
  initCachePubSub,
};
