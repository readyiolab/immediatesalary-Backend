jest.mock('../utils/infra/redis', () => ({
  get: jest.fn().mockResolvedValue(null),
  set: jest.fn().mockResolvedValue('OK'),
  del: jest.fn().mockResolvedValue(1),
  incr: jest.fn().mockResolvedValue(1),
  pipeline: jest.fn(() => ({
    incr: jest.fn().mockReturnThis(),
    exec: jest.fn().mockResolvedValue([]),
  })),
}));

const redis = require('../utils/infra/redis');
const {
  cacheMiddleware,
  normalizeCacheKeyUrl,
  invalidateApplicationListCaches,
} = require('../middleware/cacheMiddleware');

function mockRes() {
  const headers = {};
  const res = {
    statusCode: 200,
    headers,
    setHeader: jest.fn((k, v) => {
      headers[k] = v;
    }),
    status: jest.fn(function status(code) {
      res.statusCode = code;
      return res;
    }),
    json: jest.fn(function json(body) {
      res.body = body;
      return res;
    }),
    end: jest.fn(),
  };
  return res;
}

describe('cacheMiddleware acquireLock + L1 ttl', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    redis.get.mockResolvedValue(null);
  });

  test('normalizeCacheKeyUrl keeps acquireLock in the key', () => {
    const url = normalizeCacheKeyUrl({
      originalUrl: '/api/v1/admin/applications/1?include=credit&acquireLock=true',
    });
    expect(url).toContain('acquireLock=true');
    expect(url).toContain('include=credit');
  });

  test('acquireLock=true bypasses cache (controller always runs)', async () => {
    const mw = cacheMiddleware(60);
    const req = {
      method: 'GET',
      query: { include: 'credit', acquireLock: 'true' },
      originalUrl: '/api/v1/admin/applications/1?include=credit&acquireLock=true',
      user: { id: 42, role_code: 'telecaller' },
    };
    const res = mockRes();
    const next = jest.fn();

    await mw(req, res, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(res.headers['X-Cache']).toBe('BYPASS');
    expect(redis.get).not.toHaveBeenCalled();
  });

  test('acquireLock=1 also bypasses', async () => {
    const mw = cacheMiddleware(60);
    const req = {
      method: 'GET',
      query: { acquireLock: '1' },
      originalUrl: '/api/v1/admin/applications/1?acquireLock=1',
      user: { id: 42, role_code: 'telecaller' },
    };
    const res = mockRes();
    const next = jest.fn();

    await mw(req, res, next);

    expect(next).toHaveBeenCalled();
    expect(res.headers['X-Cache']).toBe('BYPASS');
  });

  test('_t bust still bypasses without acquireLock', async () => {
    const mw = cacheMiddleware(60);
    const req = {
      method: 'GET',
      query: { _t: '123' },
      originalUrl: '/api/v1/admin/applications/1/documents?_t=123',
      user: { id: 42, role_code: 'credit_manager' },
    };
    const res = mockRes();
    const next = jest.fn();

    await mw(req, res, next);

    expect(next).toHaveBeenCalled();
    expect(redis.get).not.toHaveBeenCalled();
  });

  test('MISS stores response in Redis with route TTL seconds', async () => {
    const mw = cacheMiddleware(60);
    const req = {
      method: 'GET',
      query: { include: 'credit' },
      originalUrl: '/api/v1/admin/applications/1?include=credit',
      user: { id: 99, role_code: 'credit_manager', role: 'credit_manager' },
    };
    const res = mockRes();
    const next = jest.fn(() => {
      res.json({ status: 1, data: { ok: true } });
    });

    await mw(req, res, next);

    expect(next).toHaveBeenCalled();
    expect(res.headers['X-Cache']).toBe('MISS');
    expect(redis.set).toHaveBeenCalled();
    const setArgs = redis.set.mock.calls[0];
    expect(setArgs[2]).toEqual({ ex: 60 });
  });

  test('application lists include the global application-list cache version', async () => {
    const mw = cacheMiddleware(120);
    const req = {
      method: 'GET',
      query: { page: '1' },
      originalUrl: '/api/v1/admin/applications?page=1',
      user: { id: 7, role_code: 'super_admin', role: 'super_admin' },
    };
    const res = mockRes();
    const next = jest.fn(() => res.json({ status: 1, data: { applications: [] } }));

    await mw(req, res, next);

    expect(redis.get).toHaveBeenCalledWith('cv:application_lists');
    expect(redis.set.mock.calls[0][0]).toContain(':applications-0:/api/v1/admin/applications');
  });

  test('application status changes can invalidate every admin list cache', async () => {
    await invalidateApplicationListCaches();
    expect(redis.incr).toHaveBeenCalledWith('cv:application_lists');
  });
});
