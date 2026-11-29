const redis = require('../utils/infra/redis');
const crypto = require('crypto');

const L1_CACHE = new Map();
const L1_MAX_ENTRIES = 500;
/** Fallback when an L1 entry has no ttlMs (legacy entries). Cap at route TTLs — do not exceed Redis write TTL. */
const L1_TTL = 60000;
const L1_VERSION_TTL = 300000;
const IS_PROD = process.env.NODE_ENV === 'production';
const APPLICATION_LIST_VERSION_KEY = 'cv:application_lists';

const CACHE_BUST_PARAMS = new Set(['t', '_t', '_ts']);

/** Side-effect query params: bypass HTTP cache so the controller always runs. */
const CACHE_BYPASS_PARAMS = new Set(['acquirelock']);

const PUBLIC_CACHE_PATH_PREFIXES = [
  '/api/v1/utility/pincode',
  '/api/v1/utility/ifsc',
  '/api/v1/loan/products',
  '/loan/products',
  '/api/v1/admin/lookups',
  '/admin/lookups',
];

const cacheLog = (...args) => {
  if (!IS_PROD) console.log(...args);
};

const generateETag = (body) => {
  const json = typeof body === 'string' ? body : JSON.stringify(body);
  return `W/"${crypto.createHash('md5').update(json).digest('hex')}"`;
};

const isPublicCacheRoute = (req) => {
  const path = (req.originalUrl || req.url || '').split('?')[0];
  return PUBLIC_CACHE_PATH_PREFIXES.some((p) => path.startsWith(p));
};

const isAnalyticsRoute = (req) => {
  const path = (req.originalUrl || req.url || '').split('?')[0];
  return path.startsWith('/api/v1/loan/admin/analytics/');
};

/** Collection dashboard / daily book — identical for managers/ops viewing whole book. */
const COLLECTION_SHARED_PATHS = new Set([
  '/api/v1/admin/collection/dashboard',
  '/admin/collection/dashboard',
  '/api/v1/admin/collection/daily-collections',
  '/admin/collection/daily-collections',
  '/api/v1/admin/collection/daily-collections/summary',
  '/admin/collection/daily-collections/summary',
]);

const isCollectionSharedRoute = (req) => {
  const path = (req.originalUrl || req.url || '').split('?')[0];
  return COLLECTION_SHARED_PATHS.has(path);
};

const isApplicationListRoute = (req) => {
  const path = (req.originalUrl || req.url || '').split('?')[0];
  return [
    '/api/v1/admin/applications',
    '/admin/applications',
    '/api/v1/admin/applications/counts',
    '/admin/applications/counts',
  ].includes(path);
};

const isAdminSharedRoute = (req) => {
  const path = (req.originalUrl || req.url || '').split('?')[0];
  if (isAnalyticsRoute(req)) return false;
  if (!path.startsWith('/api/v1/admin')) {
    return false;
  }
  // Global company-wide portfolio dashboard is safe & optimal to share across all staff roles
  if (path === '/api/v1/admin/dashboard' || path === '/admin/dashboard') {
    return true;
  }
  const role = String(req.user?.role_code || req.user?.role || '').toLowerCase();
  // Assignment-scoped roles must never share a list/detail cache.
  if (
    role === 'credit_manager' ||
    role === 'telecaller' ||
    role === 'underwriter' ||
    role === 'operations' ||
    role === 'operations_manager' ||
    role === 'collection_manager' ||
    role === 'collection_executive'
  ) {
    return false;
  }
  const personalAdminPrefixes = [
    '/api/v1/admin/profile',
  ];
  if (personalAdminPrefixes.some((p) => path.startsWith(p))) {
    return false;
  }
  // Backend injects credit_assigned_to / assigned_to — querystring is not unique per staff.
  if (path === '/api/v1/admin/applications' || path === '/api/v1/admin/applications/counts') {
    return false;
  }
  return true;
};

/** Cache keys include all query params except cache-bust (_t/_ts/t). */
const normalizeCacheKeyUrl = (req) => {
  const [pathname, query = ''] = (req.originalUrl || req.url || '').split('?');
  if (!query) return pathname;

  const params = new URLSearchParams(query);
  const stable = [];
  for (const [key, value] of params.entries()) {
    if (CACHE_BUST_PARAMS.has(key)) continue;
    stable.push([key, value]);
  }
  stable.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
  const qs = stable.map(([k, v]) => `${k}=${v}`).join('&');
  return qs ? `${pathname}?${qs}` : pathname;
};

const l1Set = (key, value) => {
  if (L1_CACHE.has(key)) L1_CACHE.delete(key);
  L1_CACHE.set(key, value);
  while (L1_CACHE.size > L1_MAX_ENTRIES) {
    const oldest = L1_CACHE.keys().next().value;
    L1_CACHE.delete(oldest);
  }
};

const resolveCacheUserId = (req) => {
  if (isAnalyticsRoute(req)) {
    const role = req.user?.role ?? req.admin?.role ?? 'all';
    return `analytics_shared_${role}`;
  }
  if (isCollectionSharedRoute(req)) {
    const role = String(req.user?.role_code || req.user?.role || req.admin?.role || '').toLowerCase();
    const id = req.user?.userId ?? req.user?.id ?? req.admin?.id;
    // Executives (and myQueue) always personal — payload differs by assignee.
    if (role === 'collection_executive') {
      return id != null && id !== '' ? String(id) : null;
    }
    if (req.query?.myQueue === 'true' || req.query?.myQueue === '1') {
      return id != null && id !== '' ? String(id) : null;
    }
    if (req.query?.assignedTo) {
      return `collection_shared_assigned_${req.query.assignedTo}`;
    }
    // Whole-book viewers share one scope; period/page stay in the URL key.
    return 'collection_shared_all';
  }
  if (isAdminSharedRoute(req)) {
    const role = req.user?.role ?? req.admin?.role ?? 'all';
    return `admin_shared_${role}`;
  }
  if (isPublicCacheRoute(req)) return 'public';
  const id = req.user?.userId ?? req.user?.id ?? req.admin?.id;
  if (id != null && id !== '') return String(id);
  return null;
};

const tryServeCached = (res, req, body, hitLabel) => {
  const etag = generateETag(body);
  res.setHeader('ETag', etag);
  if (req.headers['if-none-match'] === etag) {
    res.setHeader('X-Cache', hitLabel);
    return res.status(304).end();
  }
  res.setHeader('X-Cache', hitLabel);
  return res.status(200).json(body);
};

const cacheMiddleware = (ttl = 300) => {
  return async (req, res, next) => {
    if (req.method !== 'GET') return next();

    const cacheStarted = req._phaseTiming ? Date.now() : null;
    const finishCachePhase = () => {
      if (cacheStarted != null && req._phaseTiming) {
        req._phaseTiming.cacheMs = (req._phaseTiming.cacheMs || 0) + (Date.now() - cacheStarted);
      }
    };

    if (req.query.t || req.query._t || req.query._ts) {
      res.setHeader('Cache-Control', 'private, no-store, max-age=0, must-revalidate');
      finishCachePhase();
      return next();
    }

    // Lock acquisition (and similar side effects) must always hit the controller.
    // Caching the GET would skip lockApplication on HIT (telecaller concurrency bug).
    const bypassSideEffect = Object.keys(req.query || {}).some((key) => {
      if (!CACHE_BYPASS_PARAMS.has(String(key).toLowerCase())) return false;
      const v = String(req.query[key] ?? '').toLowerCase();
      return v === 'true' || v === '1' || v === 'yes';
    });
    if (bypassSideEffect) {
      res.setHeader('Cache-Control', 'private, no-store, max-age=0, must-revalidate');
      res.setHeader('X-Cache', 'BYPASS');
      finishCachePhase();
      return next();
    }

    const userId = resolveCacheUserId(req);
    if (!userId) {
      res.setHeader('Cache-Control', 'private, no-store, max-age=0, must-revalidate');
      finishCachePhase();
      return next();
    }

    const cacheUrl = normalizeCacheKeyUrl(req);
    const now = Date.now();

    try {
      res.setHeader('Cache-Control', 'private, no-store, max-age=0, must-revalidate');
      res.setHeader('Vary', 'Cookie, Authorization');
      const versionKey = userId.startsWith('analytics_shared_')
        ? 'cv:analytics'
        : userId.startsWith('collection_shared')
          ? 'cv:collection_shared'
          : userId.startsWith('admin_shared_')
            ? 'cv:admin_shared'
            : `cv:${userId}`;
      const versionEntry = L1_CACHE.get(versionKey);
      let version = versionEntry?.data ?? 0;
      const usesApplicationListVersion = isApplicationListRoute(req);
      let applicationListVersion = usesApplicationListVersion
        ? (await redis.get(APPLICATION_LIST_VERSION_KEY)) || 0
        : null;
      const cacheVersion = () => usesApplicationListVersion
        ? `${version}:applications-${applicationListVersion}`
        : version;

      // L1 age must not exceed the route's Redis TTL (previously a fixed 180s outlived 60s detail keys).
      const l1TtlMs = Number(ttl) > 0 ? Number(ttl) * 1000 : L1_TTL;
      const tryL1 = (v) => {
        const cacheKey = `cache:res:v${v}:${cacheUrl}:${userId}`;
        const l1 = L1_CACHE.get(cacheKey);
        if (!l1) return null;
        const maxAge = Number.isFinite(l1.ttlMs) && l1.ttlMs > 0 ? l1.ttlMs : l1TtlMs;
        if (now - l1.timestamp < maxAge) {
          return { cacheKey, l1 };
        }
        return null;
      };

      const l1Hit = tryL1(cacheVersion());
      if (l1Hit) {
        cacheLog(`⚡ [Cache] HIT-L1 (Memory): ${cacheUrl}`);
        finishCachePhase();
        return tryServeCached(res, req, l1Hit.l1.data, 'HIT-L1');
      }

      const versionStale =
        !versionEntry || now - versionEntry.timestamp > L1_VERSION_TTL;
      if (versionStale) {
        version = (await redis.get(versionKey)) || 0;
        l1Set(versionKey, { data: version, timestamp: now });

        if (usesApplicationListVersion) {
          applicationListVersion = (await redis.get(APPLICATION_LIST_VERSION_KEY)) || 0;
        }
        const l1AfterVersion = tryL1(cacheVersion());
        if (l1AfterVersion) {
          cacheLog(`⚡ [Cache] HIT-L1 (Memory): ${cacheUrl}`);
          finishCachePhase();
          return tryServeCached(res, req, l1AfterVersion.l1.data, 'HIT-L1');
        }
      }

      const cacheKey = `cache:res:v${cacheVersion()}:${cacheUrl}:${userId}`;

      const cached = await redis.get(cacheKey);
      if (cached) {
        cacheLog(`🌐 [Cache] HIT-L2 (Redis): ${cacheUrl} [v${version}]`);
        l1Set(cacheKey, { data: cached, timestamp: now, ttlMs: l1TtlMs });
        finishCachePhase();
        return tryServeCached(res, req, cached, 'HIT-L2');
      }

      cacheLog(`🔍 [Cache] MISS (Database): ${cacheUrl} [v${version}]`);
      res.setHeader('X-Cache', 'MISS');
      const originalJson = res.json;
      res.json = function (body) {
        res.json = originalJson;
        if (res.statusCode === 200 && body) {
          l1Set(cacheKey, { data: body, timestamp: Date.now(), ttlMs: l1TtlMs });
          redis.set(cacheKey, body, { ex: ttl }).catch(() => {});
          const etag = generateETag(body);
          res.setHeader('ETag', etag);
        }
        return originalJson.call(this, body);
      };
      finishCachePhase();
      next();
    } catch (err) {
      console.error('[Cache] Middleware Error:', err);
      res.setHeader('X-Cache', 'BYPASS');
      finishCachePhase();
      next();
    }
  };
};

const clearCacheCooldowns = new Map();

async function invalidateApplicationListCaches() {
  try {
    await redis.incr(APPLICATION_LIST_VERSION_KEY);
  } catch (err) {
    console.error('[Cache] Application-list invalidation failed:', err.message);
  }
  for (const key of L1_CACHE.keys()) {
    if (key.includes(':/api/v1/admin/applications') || key.includes(':/admin/applications')) {
      L1_CACHE.delete(key);
    }
  }
}

const clearCache = async (userId, options = {}) => {
  if (!userId) return;

  if (userId === 'analytics_shared') {
    const keysToDelete = [];
    for (const key of L1_CACHE.keys()) {
      if (key.includes(':analytics_shared_') || key === 'cv:analytics') {
        keysToDelete.push(key);
      }
    }
    keysToDelete.forEach(k => L1_CACHE.delete(k));

    try {
      const versionKey = 'cv:analytics';
      await redis.incr(versionKey);
      L1_CACHE.delete(versionKey);
      cacheLog('🧹 [Cache] Cleared analytics cache (version incremented)');
    } catch (err) {
      console.error('[Cache] Analytics Clear Error:', err);
    }
    return;
  }

  if (userId === 'admin_shared') {
    // Collect keys to delete before removing to avoid mutating map during iteration
    const keysToDelete = [];
    for (const key of L1_CACHE.keys()) {
      if (
        key.includes(':admin_shared_') ||
        key === 'cv:admin_shared' ||
        key.includes(':collection_shared') ||
        key === 'cv:collection_shared'
      ) {
        keysToDelete.push(key);
      }
    }
    keysToDelete.forEach(k => L1_CACHE.delete(k));

    try {
      const pipe = redis.pipeline();
      pipe.incr('cv:admin_shared');
      pipe.incr('cv:collection_shared');
      await pipe.exec();
      L1_CACHE.delete('cv:admin_shared');
      L1_CACHE.delete('cv:collection_shared');
      cacheLog(`🧹 [Cache] Cleared global shared admin + collection book cache (version incremented)`);
    } catch (err) {
      console.error('[Cache] Global Shared Admin Clear Error:', err);
    }
    return;
  }

  if (userId === 'collection_shared') {
    const keysToDelete = [];
    for (const key of L1_CACHE.keys()) {
      if (key.includes(':collection_shared') || key === 'cv:collection_shared') {
        keysToDelete.push(key);
      }
    }
    keysToDelete.forEach((k) => L1_CACHE.delete(k));

    try {
      await redis.incr('cv:collection_shared');
      L1_CACHE.delete('cv:collection_shared');
      cacheLog('🧹 [Cache] Cleared collection shared book cache (version incremented)');
    } catch (err) {
      console.error('[Cache] Collection Shared Clear Error:', err);
    }
    return;
  }

  const userSuffix = `:${userId}`;
  const keysToDelete = [];
  for (const key of L1_CACHE.keys()) {
    if (key.endsWith(userSuffix) || key === `cv:${userId}`) {
      keysToDelete.push(key);
    }
  }
  keysToDelete.forEach(k => L1_CACHE.delete(k));

  const now = Date.now();
  const lastClear = clearCacheCooldowns.get(userId) || 0;
  const shouldLog = now - lastClear >= 2000;
  if (shouldLog) clearCacheCooldowns.set(userId, now);

  try {
    const versionKey = `cv:${userId}`;
    L1_CACHE.delete(versionKey);

    const pipe = redis.pipeline();
    pipe.incr(versionKey);

    const invalidateShared =
      options.shared !== false && userId !== 'public' && userId !== 'guest';
    if (invalidateShared) {
      const sharedKeysToDelete = [];
      for (const key of L1_CACHE.keys()) {
        if (
          key.includes(':admin_shared_') ||
          key === 'cv:admin_shared' ||
          key.includes(':collection_shared') ||
          key === 'cv:collection_shared'
        ) {
          sharedKeysToDelete.push(key);
        }
      }
      sharedKeysToDelete.forEach(k => L1_CACHE.delete(k));
      pipe.incr('cv:admin_shared');
      pipe.incr('cv:collection_shared');
      try {
        const { clearDashboardStatsCache } = require('../modules/admin/services/dashboard/dashboardService');
        clearDashboardStatsCache();
      } catch (_) {}
    }

    await pipe.exec();

    if (shouldLog) {
      cacheLog(`🧹 [Cache] Cleared for user ${userId} (version incremented)`);
    }

    try {
      const creditPolicyService = require('../modules/loan/services/credit-policy/creditPolicyService');
      creditPolicyService.invalidateReloanEligibilityCache(userId);
    } catch (_) { /* optional */ }
  } catch (err) {
    console.error('[Cache] Clear Error:', err);
    clearCacheCooldowns.delete(userId);
  }
};

async function clearApplicationStakeholderCaches(applicationId, extraAdminIds = []) {
  if (!applicationId) return;

  const db = require('../config/database');
  const TABLES = require('../config/tables');
  const { clearStatusCountsForAdmins } = require('../modules/admin/services/applications/applicationCache');

  // Application rows are cached per admin, but a workflow/webhook update must
  // invalidate every viewer's list, including admins who are not assignees.
  await invalidateApplicationListCaches();

  let row = null;
  try {
    row = await db.select(
      TABLES.LOAN_APPLICATIONS,
      'id, user_id, credit_assigned_to, underwriter_assigned_to, ops_assigned_to, assigned_to',
      'id = ?',
      [applicationId]
    );
  } catch (err) {
    console.error('[Cache] Stakeholder lookup failed:', err.message);
  }

  const adminIds = new Set(
    [
      row?.credit_assigned_to,
      row?.underwriter_assigned_to,
      row?.ops_assigned_to,
      row?.assigned_to,
      ...(Array.isArray(extraAdminIds) ? extraAdminIds : [extraAdminIds]),
    ]
      .map((id) => Number(id))
      .filter((id) => Number.isFinite(id) && id > 0)
  );

  // A status or assignment change affects portfolio counts beyond the current
  // application's assignees (including Super Admin's portfolio-wide counts).
  // Clear every cached role/admin aggregate so status chips cannot show stale
  // counts while the filtered application query already reflects the new state.
  clearStatusCountsForAdmins();

  const tasks = [...adminIds].map((id) => clearCache(id, { shared: false }));
  if (row?.user_id) {
    tasks.push(clearCache(row.user_id, { shared: false }));
  }
  await Promise.all(tasks);
}

/** Fast path: loan product catalog is cached under `public` only — avoid triple clearCache on toggles. */
const clearLoanProductsCache = async () => {
  const keysToDelete = [];
  for (const key of L1_CACHE.keys()) {
    if (key.includes('/loan/products') || key === 'cv:public') {
      keysToDelete.push(key);
    }
  }
  keysToDelete.forEach((k) => L1_CACHE.delete(k));

  try {
    await redis.incr('cv:public');
    L1_CACHE.delete('cv:public');
    cacheLog('🧹 [Cache] Cleared loan products catalog');
  } catch (err) {
    console.error('[Cache] Loan products clear error:', err.message);
  }
};

module.exports = {
  cacheMiddleware,
  clearCache,
  clearLoanProductsCache,
  clearApplicationStakeholderCaches,
  invalidateApplicationListCaches,
  normalizeCacheKeyUrl,
  generateETag,
};
