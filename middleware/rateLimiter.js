const rateLimiterEngine = require('../utils/rate-limiter/RateLimiterEngine');

/**
 * PRODUCTION-GRADE DISTRIBUTED RATE LIMITING MIDDLEWARE
 *
 * Implements System Design patterns:
 * 1. Token Bucket (Lazy refill, burst allowance, O(1) in Redis) for API & User quotas.
 * 2. Sliding Window (Atomic Sorted Set, zero boundary spike) for Auth, Login & OTP.
 * 3. Atomic Redis Lua Scripts: Eliminates TOCTOU race conditions.
 * 4. Composite Keys: Combines IP + Client Fingerprint (UA, Lang, DeviceId) or User ID to prevent IP rotation bypass and NAT collision.
 * 5. Failure Mode Protection:
 *    - In-Memory LRU fallback on Redis disconnect.
 *    - Fail-Closed for Auth / Security endpoints.
 *    - Fail-Open for General API availability.
 * 6. RFC Compliance: Sets Retry-After, X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset.
 */

const isAdminRequest = (req) => {
  const path = req.originalUrl || req.baseUrl || req.url || '';
  return (
    path.includes('/admin') ||
    path.includes('/bre') ||
    Boolean(req.admin) ||
    Boolean(req.user?.role) ||
    Boolean(req.user?.role_code)
  );
};

const setRateLimitHeaders = (res, result) => {
  if (!res || !result) return;
  if (result.totalLimit != null) {
    res.set('X-RateLimit-Limit', String(result.totalLimit));
  }
  if (result.remaining != null) {
    res.set('X-RateLimit-Remaining', String(result.remaining));
  }
  const resetEpoch = Math.ceil(Date.now() / 1000) + (result.retryAfter || 0);
  res.set('X-RateLimit-Reset', String(resetEpoch));
};

/**
 * AUTH RATE LIMITER
 * Algorithm: Sliding Window (Redis Sorted Set / Memory interpolation)
 * Protection: Brute-force & credential stuffing on Login, Register, OTP.
 * Limit: 20 requests per 60-second sliding window.
 * Failure Policy: Fail-Closed (protect authentication endpoints if stores crash).
 */
const authLimiter = async (req, res, next) => {
  if (isAdminRequest(req)) {
    return next();
  }

  const key = rateLimiterEngine.generateKey(req, 'rl:sw:auth');
  const limit = parseInt(process.env.RATE_LIMIT_AUTH_POINTS || '20', 10);
  const windowSeconds = parseInt(process.env.RATE_LIMIT_AUTH_DURATION || '60', 10);

  try {
    const result = await rateLimiterEngine.consumeSlidingWindow(key, limit, windowSeconds);
    setRateLimitHeaders(res, result);

    if (!result.allowed) {
      const retryAfter = result.retryAfter || 1;
      res.set('Retry-After', String(retryAfter));
      return res.status(429).json({
        status: 0,
        success: false,
        message: 'Too many authentication attempts. Please try again later.',
        retryAfter: `${retryAfter}s`,
      });
    }

    return next();
  } catch (err) {
    console.error('[RateLimiter] Auth limiter error (Fail-Closed):', err?.message || err);
    return res.status(503).json({
      status: 0,
      success: false,
      message: 'Authentication service temporarily unavailable. Please retry in a moment.',
    });
  }
};

/**
 * API RATE LIMITER
 * Algorithm: Token Bucket (Lazy refill)
 * Protection: Protects backend from downstream traffic surges while allowing bursts.
 * Capacity: 60 tokens (max burst)
 * Rate: 10 tokens / sec
 * Failure Policy: Fail-Open with In-Memory fallback.
 */
const apiLimiter = async (req, res, next) => {
  if (isAdminRequest(req)) {
    return next();
  }

  const key = rateLimiterEngine.generateKey(req, 'rl:tb:api');
  const capacity = parseInt(process.env.RATE_LIMIT_API_CAPACITY || '60', 10);
  const refillRate = parseFloat(process.env.RATE_LIMIT_API_RATE || '10'); // tokens per second

  try {
    const result = await rateLimiterEngine.consumeTokenBucket(key, capacity, refillRate, 1);
    setRateLimitHeaders(res, result);

    if (!result.allowed) {
      const retryAfter = result.retryAfter || 1;
      res.set('Retry-After', String(retryAfter));
      return res.status(429).json({
        status: 0,
        success: false,
        message: 'Too many requests. Please slow down.',
        retryAfter: `${retryAfter}s`,
      });
    }

    return next();
  } catch (err) {
    console.error('[RateLimiter] API limiter error (Fail-Open):', err?.message || err);
    return next();
  }
};

/**
 * USER RATE LIMITER
 * Algorithm: Token Bucket per authenticated customer
 * Capacity: 100 tokens
 * Rate: 5 tokens / sec
 * Exemption: Staff & Underwriters are exempt.
 */
const userLimiter = async (req, res, next) => {
  if (isAdminRequest(req)) {
    return next();
  }

  const userId = req.user?.userId || req.user?.id || null;
  if (!userId) {
    return next();
  }

  const key = `rl:tb:user:${userId}`;
  const capacity = parseInt(process.env.RATE_LIMIT_USER_CAPACITY || '100', 10);
  const refillRate = parseFloat(process.env.RATE_LIMIT_USER_RATE || '5');

  try {
    const result = await rateLimiterEngine.consumeTokenBucket(key, capacity, refillRate, 1);
    setRateLimitHeaders(res, result);

    if (!result.allowed) {
      const retryAfter = result.retryAfter || 1;
      res.set('Retry-After', String(retryAfter));
      return res.status(429).json({
        status: 0,
        success: false,
        message: 'Too many requests for this account. Please slow down.',
        retryAfter: `${retryAfter}s`,
      });
    }

    return next();
  } catch (err) {
    console.error('[RateLimiter] User limiter error (Fail-Open):', err?.message || err);
    return next();
  }
};

/**
 * ADMIN / STAFF RATE LIMITER
 * Algorithm: Sliding Window
 * Protection: Caps staff API volume without sharing the customer token bucket.
 * Does NOT use isAdminRequest skip (staff are the target of this limiter).
 * Key: admin:<id> when authenticated, else IP+fingerprint (covers login paths).
 */
const adminLimiter = async (req, res, next) => {
  const adminId = req.admin?.id || req.user?.id || null;
  const key = adminId
    ? `rl:sw:admin:a:${adminId}`
    : rateLimiterEngine.generateKey(req, 'rl:sw:admin');
  const limit = parseInt(process.env.RATE_LIMIT_ADMIN_POINTS || '300', 10);
  const windowSeconds = parseInt(process.env.RATE_LIMIT_ADMIN_DURATION || '60', 10);

  try {
    const result = await rateLimiterEngine.consumeSlidingWindow(key, limit, windowSeconds);
    setRateLimitHeaders(res, result);

    if (!result.allowed) {
      const retryAfter = result.retryAfter || 1;
      res.set('Retry-After', String(retryAfter));
      return res.status(429).json({
        status: 0,
        success: false,
        message: 'Too many staff requests. Please slow down.',
        retryAfter: `${retryAfter}s`,
      });
    }

    return next();
  } catch (err) {
    console.error('[RateLimiter] Admin limiter error (Fail-Open):', err?.message || err);
    return next();
  }
};

/**
 * Factory for creating custom route limiters.
 */
const createCustomLimiter = (options = {}) => {
  const {
    algorithm = 'sliding_window', // 'token_bucket' | 'sliding_window' | 'fixed_window'
    limit = 60,
    windowSeconds = 60,
    capacity = 30,
    rate = 2,
    prefix = 'rl:custom',
    failClosed = false,
    message = 'Too many requests. Please try again later.',
  } = options;

  return async (req, res, next) => {
    if (isAdminRequest(req)) return next();

    const key = rateLimiterEngine.generateKey(req, prefix);
    try {
      let result;
      if (algorithm === 'token_bucket') {
        result = await rateLimiterEngine.consumeTokenBucket(key, capacity, rate, 1);
      } else if (algorithm === 'fixed_window') {
        result = await rateLimiterEngine.consumeFixedWindow(key, limit, windowSeconds);
      } else {
        result = await rateLimiterEngine.consumeSlidingWindow(key, limit, windowSeconds, 1);
      }

      setRateLimitHeaders(res, result);

      if (!result.allowed) {
        const retryAfter = result.retryAfter || 1;
        res.set('Retry-After', String(retryAfter));
        return res.status(429).json({
          status: 0,
          success: false,
          message,
          retryAfter: `${retryAfter}s`,
        });
      }

      return next();
    } catch (err) {
      console.error(`[RateLimiter] Custom limiter error for ${prefix}:`, err?.message || err);
      if (failClosed) {
        return res.status(503).json({
          status: 0,
          success: false,
          message: 'Service temporarily unavailable.',
        });
      }
      return next();
    }
  };
};

module.exports = {
  authLimiter,
  apiLimiter,
  userLimiter,
  adminLimiter,
  createCustomLimiter,
  rateLimiterEngine,
  isAdminRequest,
};
