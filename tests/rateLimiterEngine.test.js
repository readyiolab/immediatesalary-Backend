const { RateLimiterEngine } = require('../utils/rate-limiter/RateLimiterEngine');
const { isAdminRequest } = require('../middleware/rateLimiter');

describe('RateLimiterEngine & Middleware Suite', () => {
  let engine;

  beforeEach(() => {
    // Instantiate engine with memory-only mode to test deterministic behavior
    engine = new RateLimiterEngine({ redisClient: null });
    engine.useRedis = false;
  });

  describe('Composite Key Generation', () => {
    test('generates user-scoped key for authenticated requests', () => {
      const req = {
        user: { userId: 4521 },
        ip: '192.168.1.5',
      };
      const key = engine.generateKey(req, 'rl:test');
      expect(key).toBe('rl:test:u:4521');
    });

    test('generates composite fingerprint key for anonymous requests', () => {
      const req = {
        headers: {
          'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
          'accept-language': 'en-US,en;q=0.9',
          'x-forwarded-for': '203.0.113.195',
        },
      };
      const key = engine.generateKey(req, 'rl:test');
      expect(key).toContain('rl:test:ip:203.0.113.195:fp:');
    });

    test('differentiates distinct user agents from same IP to mitigate NAT collision', () => {
      const reqA = {
        headers: {
          'user-agent': 'Chrome/120',
          'x-forwarded-for': '198.51.100.1',
        },
      };
      const reqB = {
        headers: {
          'user-agent': 'Firefox/122',
          'x-forwarded-for': '198.51.100.1',
        },
      };
      const keyA = engine.generateKey(reqA, 'rl:test');
      const keyB = engine.generateKey(reqB, 'rl:test');
      expect(keyA).not.toBe(keyB);
    });
  });

  describe('Token Bucket Algorithm', () => {
    test('allows bursts up to capacity and tracks remaining tokens', async () => {
      const key = 'test:tb:user:1';
      const capacity = 5;
      const rate = 1; // 1 token per second

      // Consume 5 tokens in burst
      for (let i = 0; i < 5; i++) {
        const res = await engine.consumeTokenBucket(key, capacity, rate, 1);
        expect(res.allowed).toBe(true);
      }

      // 6th attempt should be blocked
      const blocked = await engine.consumeTokenBucket(key, capacity, rate, 1);
      expect(blocked.allowed).toBe(false);
      expect(blocked.remaining).toBe(0);
      expect(blocked.retryAfter).toBeGreaterThanOrEqual(1);
    });

    test('refills tokens over time', async () => {
      const key = 'test:tb:refill';
      const capacity = 2;
      const rate = 10; // 10 tokens per second

      // Exhaust capacity
      await engine.consumeTokenBucket(key, capacity, rate, 1);
      await engine.consumeTokenBucket(key, capacity, rate, 1);
      const blocked = await engine.consumeTokenBucket(key, capacity, rate, 1);
      expect(blocked.allowed).toBe(false);

      // Advance time by 300ms (refilling ~3 tokens)
      const nowFuture = Date.now() / 1000 + 0.3;
      const refilled = engine.memoryFallback.tokenBucket(key, capacity, rate, 1, nowFuture);
      expect(refilled.allowed).toBe(true);
    });
  });

  describe('Sliding Window Algorithm', () => {
    test('enforces strict limits without edge burst loophole', async () => {
      const key = 'test:sw:auth:1';
      const limit = 3;
      const windowSeconds = 60;

      const r1 = await engine.consumeSlidingWindow(key, limit, windowSeconds);
      const r2 = await engine.consumeSlidingWindow(key, limit, windowSeconds);
      const r3 = await engine.consumeSlidingWindow(key, limit, windowSeconds);

      expect(r1.allowed).toBe(true);
      expect(r2.allowed).toBe(true);
      expect(r3.allowed).toBe(true);

      const r4 = await engine.consumeSlidingWindow(key, limit, windowSeconds);
      expect(r4.allowed).toBe(false);
      expect(r4.retryAfter).toBeGreaterThan(0);
    });
  });

  describe('Admin Exemption', () => {
    test('exempts admin routes and authorized roles', () => {
      expect(isAdminRequest({ originalUrl: '/api/v1/admin/loans' })).toBe(true);
      expect(isAdminRequest({ originalUrl: '/api/v1/bre/evaluate' })).toBe(true);
      expect(isAdminRequest({ user: { role: 'UNDERWRITER' } })).toBe(true);
      expect(isAdminRequest({ user: { role_code: 'CREDIT_MANAGER' } })).toBe(true);
      expect(isAdminRequest({ originalUrl: '/api/v1/loan/apply' })).toBe(false);
    });
  });

  describe('adminLimiter', () => {
    const prevPoints = process.env.RATE_LIMIT_ADMIN_POINTS;
    const prevDuration = process.env.RATE_LIMIT_ADMIN_DURATION;

    afterEach(() => {
      if (prevPoints === undefined) delete process.env.RATE_LIMIT_ADMIN_POINTS;
      else process.env.RATE_LIMIT_ADMIN_POINTS = prevPoints;
      if (prevDuration === undefined) delete process.env.RATE_LIMIT_ADMIN_DURATION;
      else process.env.RATE_LIMIT_ADMIN_DURATION = prevDuration;
    });

    test('returns 429 when staff sliding window is exceeded', async () => {
      process.env.RATE_LIMIT_ADMIN_POINTS = '2';
      process.env.RATE_LIMIT_ADMIN_DURATION = '60';
      jest.resetModules();
      const { adminLimiter: limitedAdmin } = require('../middleware/rateLimiter');

      const req = { admin: { id: 99101 }, headers: {}, ip: '127.0.0.1' };
      const makeRes = () => {
        const res = {
          statusCode: 200,
          headers: {},
          set: jest.fn((k, v) => { res.headers[k] = v; }),
          status: jest.fn((code) => { res.statusCode = code; return res; }),
          json: jest.fn((body) => { res.body = body; return res; }),
        };
        return res;
      };

      const next1 = jest.fn();
      const next2 = jest.fn();
      const next3 = jest.fn();
      await limitedAdmin(req, makeRes(), next1);
      await limitedAdmin(req, makeRes(), next2);
      const res3 = makeRes();
      await limitedAdmin(req, res3, next3);

      expect(next1).toHaveBeenCalled();
      expect(next2).toHaveBeenCalled();
      expect(next3).not.toHaveBeenCalled();
      expect(res3.statusCode).toBe(429);
      expect(res3.headers['Retry-After']).toBeDefined();
    });
  });
});
