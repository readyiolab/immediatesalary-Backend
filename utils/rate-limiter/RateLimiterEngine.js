const crypto = require('crypto');
const redisClient = require('../infra/redisClient');
const {
  TOKEN_BUCKET_LUA,
  SLIDING_WINDOW_LUA,
  ATOMIC_FIXED_WINDOW_LUA,
} = require('./rateLimiterLua');

/**
 * In-memory fallback stores (LRU-like cache to prevent memory exhaustion).
 * Active when Redis is offline or when RATE_LIMIT_STORE=memory.
 */
class InMemoryRateLimiter {
  constructor(maxKeys = 10000) {
    this.maxKeys = maxKeys;
    this.tbStore = new Map(); // key -> { tokens, last }
    this.swStore = new Map(); // key -> array of timestamps
  }

  _evictOldest() {
    if (this.tbStore.size > this.maxKeys) {
      const first = this.tbStore.keys().next().value;
      if (first) this.tbStore.delete(first);
    }
    if (this.swStore.size > this.maxKeys) {
      const first = this.swStore.keys().next().value;
      if (first) this.swStore.delete(first);
    }
  }

  tokenBucket(key, capacity, rate, cost = 1, now = Date.now() / 1000) {
    this._evictOldest();
    let entry = this.tbStore.get(key);
    if (!entry) {
      entry = { tokens: capacity, last: now };
    } else {
      const delta = Math.max(0, now - entry.last);
      entry.tokens = Math.min(capacity, entry.tokens + delta * rate);
      entry.last = now;
    }

    if (entry.tokens < cost) {
      const waitTime = Math.ceil((cost - entry.tokens) / rate);
      this.tbStore.set(key, entry);
      return { allowed: false, remaining: Math.floor(entry.tokens), retryAfter: waitTime };
    }

    entry.tokens -= cost;
    this.tbStore.set(key, entry);
    return { allowed: true, remaining: Math.floor(entry.tokens), retryAfter: 0 };
  }

  slidingWindow(key, limit, windowMs, cost = 1, now = Date.now()) {
    this._evictOldest();
    const cutoff = now - windowMs;
    let timestamps = this.swStore.get(key) || [];
    timestamps = timestamps.filter((t) => t > cutoff);

    if (timestamps.length + cost > limit) {
      const oldest = timestamps[0] || now;
      const retryAfter = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      this.swStore.set(key, timestamps);
      return { allowed: false, remaining: Math.max(0, limit - timestamps.length), retryAfter };
    }

    for (let i = 0; i < cost; i++) {
      timestamps.push(now);
    }
    this.swStore.set(key, timestamps);
    return { allowed: true, remaining: limit - timestamps.length, retryAfter: 0 };
  }
}

const memoryFallback = new InMemoryRateLimiter(20000);

class RateLimiterEngine {
  constructor(options = {}) {
    this.redis = options.redisClient || redisClient;
    this.useRedis = process.env.RATE_LIMIT_STORE !== 'memory';
    this.memoryFallback = memoryFallback;
  }

  /**
   * Resolves client IP handling common proxies and Cloudflare.
   */
  getClientIp(req) {
    if (!req) return '127.0.0.1';
    const cfIp = req.headers?.['cf-connecting-ip'];
    if (cfIp) return String(cfIp).trim();
    const forwarded = req.headers?.['x-forwarded-for'];
    if (forwarded) {
      const first = String(forwarded).split(',')[0].trim();
      if (first) return first;
    }
    const realIp = req.headers?.['x-real-ip'];
    if (realIp) return String(realIp).trim();
    return req.ip || req.socket?.remoteAddress || '127.0.0.1';
  }

  /**
   * Generates composite key to prevent limit bypass via IP rotation or NAT collision.
   * Format: <prefix>:<scope>
   * If user is authenticated: <prefix>:u:<userId>
   * If anonymous: <prefix>:ip:<ip>:fp:<fingerprint>
   */
  generateKey(req, prefix = 'rl') {
    const userId = req.user?.userId || req.user?.id || req.body?.userId || null;
    const ip = this.getClientIp(req);

    if (userId) {
      return `${prefix}:u:${userId}`;
    }

    // Fingerprint based on User-Agent + Accept-Language + optional client Device ID
    const ua = req.headers?.['user-agent'] || 'unknown_ua';
    const lang = req.headers?.['accept-language'] || 'unknown_lang';
    const deviceId = req.headers?.['x-device-id'] || req.body?.deviceId || '';
    const rawFp = `${ua}|${lang}|${deviceId}`;
    const fpHash = crypto.createHash('sha256').update(rawFp).digest('hex').substring(0, 12);

    return `${prefix}:ip:${ip}:fp:${fpHash}`;
  }

  /**
   * Token Bucket rate limiter (Atomic Lua execution in Redis with memory fallback).
   * Ideal for general APIs needing burst tolerance.
   *
   * @param {string} key
   * @param {number} capacity - Max burst tokens
   * @param {number} rate - Tokens refilled per second
   * @param {number} cost - Tokens to consume (default 1)
   */
  async consumeTokenBucket(key, capacity, rate, cost = 1) {
    const nowSec = Date.now() / 1000;
    const ttl = Math.max(3600, Math.ceil(capacity / rate) * 2);

    if (this.useRedis && this.redis && this.redis.status === 'ready') {
      try {
        const res = await this.redis.eval(
          TOKEN_BUCKET_LUA,
          1,
          key,
          capacity,
          rate,
          cost,
          nowSec,
          ttl
        );
        const [allowed, remaining, waitTime] = res;
        return {
          allowed: Number(allowed) === 1,
          remaining: Number(remaining),
          retryAfter: Number(waitTime),
          totalLimit: capacity,
          source: 'redis_token_bucket',
        };
      } catch (err) {
        console.warn('[RateLimiterEngine] Redis token bucket error, falling back to memory:', err.message);
      }
    }

    const memRes = this.memoryFallback.tokenBucket(key, capacity, rate, cost, nowSec);
    return {
      ...memRes,
      totalLimit: capacity,
      source: 'memory_fallback_token_bucket',
    };
  }

  /**
   * Sliding Window rate limiter (Atomic Redis Sorted Set with memory fallback).
   * Interpolates across time, completely preventing window-edge boundary spikes.
   * Ideal for sensitive authentication, login, and OTP endpoints.
   *
   * @param {string} key
   * @param {number} limit - Maximum requests allowed in window
   * @param {number} windowSeconds - Window duration in seconds
   * @param {number} cost - Number of requests (default 1)
   */
  async consumeSlidingWindow(key, limit, windowSeconds, cost = 1) {
    const nowMs = Date.now();
    const windowMs = windowSeconds * 1000;

    if (this.useRedis && this.redis && this.redis.status === 'ready') {
      try {
        const res = await this.redis.eval(
          SLIDING_WINDOW_LUA,
          1,
          key,
          nowMs,
          windowMs,
          limit,
          cost
        );
        const [allowed, remaining, retryAfter] = res;
        return {
          allowed: Number(allowed) === 1,
          remaining: Number(remaining),
          retryAfter: Number(retryAfter),
          totalLimit: limit,
          source: 'redis_sliding_window',
        };
      } catch (err) {
        console.warn('[RateLimiterEngine] Redis sliding window error, falling back to memory:', err.message);
      }
    }

    const memRes = this.memoryFallback.slidingWindow(key, limit, windowMs, cost, nowMs);
    return {
      ...memRes,
      totalLimit: limit,
      source: 'memory_fallback_sliding_window',
    };
  }

  /**
   * Atomic Fixed Window limiter (Atomic INCR + EXPIRE).
   * Lightweight for high-throughput low-risk background routes.
   *
   * @param {string} key
   * @param {number} limit
   * @param {number} windowSeconds
   */
  async consumeFixedWindow(key, limit, windowSeconds) {
    if (this.useRedis && this.redis && this.redis.status === 'ready') {
      try {
        const res = await this.redis.eval(
          ATOMIC_FIXED_WINDOW_LUA,
          1,
          key,
          limit,
          windowSeconds
        );
        const [allowed, remaining, ttl] = res;
        return {
          allowed: Number(allowed) === 1,
          remaining: Number(remaining),
          retryAfter: Number(ttl),
          totalLimit: limit,
          source: 'redis_fixed_window',
        };
      } catch (err) {
        console.warn('[RateLimiterEngine] Redis fixed window error, falling back to memory:', err.message);
      }
    }

    const memRes = this.memoryFallback.slidingWindow(key, limit, windowSeconds * 1000, 1, Date.now());
    return {
      ...memRes,
      totalLimit: limit,
      source: 'memory_fallback_fixed_window',
    };
  }
}

module.exports = new RateLimiterEngine();
module.exports.RateLimiterEngine = RateLimiterEngine;
