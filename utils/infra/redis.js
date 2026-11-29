/**
 * Redis client — uses ioredis (TCP) instead of Upstash REST.
 * REST added ~150–400 ms per get/set; TCP is ~2–15 ms (same Upstash endpoint as rate limiter).
 */
const redisClient = require('./redisClient');

function serialize(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function deserialize(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'string') return raw;
  if (raw === '') return null;
  const first = raw.charAt(0);
  if (first === '{' || first === '[') {
    try {
      return JSON.parse(raw);
    } catch {
      return raw;
    }
  }
  if (/^-?\d+$/.test(raw)) return parseInt(raw, 10);
  return raw;
}

// Circuit Breaker state
let circuitOpen = false;
let circuitOpenUntil = 0;
let lastTripLogAt = 0;
const CIRCUIT_COOLDOWN_MS = 30000;

function isCircuitTripped() {
  if (!circuitOpen) return false;
  if (Date.now() > circuitOpenUntil) {
    circuitOpen = false; // Half-open: allow next call through as probe
    return false;
  }
  return true;
}

function tripCircuit(err) {
  circuitOpen = true;
  circuitOpenUntil = Date.now() + CIRCUIT_COOLDOWN_MS;
  const now = Date.now();
  if (now - lastTripLogAt > CIRCUIT_COOLDOWN_MS) {
    lastTripLogAt = now;
    console.warn('[Redis] Circuit breaker tripped (falling back to DB):', err?.message || err);
  }
}

class RedisPipeline {
  constructor(client) {
    this._pipe = client.pipeline();
    this._ops = [];
  }

  incr(key) {
    this._pipe.incr(key);
    this._ops.push('incr');
    return this;
  }

  ttl(key) {
    this._pipe.ttl(key);
    this._ops.push('ttl');
    return this;
  }

  async exec() {
    if (isCircuitTripped()) return [];
    try {
      const results = await this._pipe.exec();
      if (!results) return [];
      return results.map(([, value]) => value);
    } catch (err) {
      tripCircuit(err);
      return [];
    }
  }
}

const redis = {
  isAvailable() {
    return !isCircuitTripped();
  },

  async get(key) {
    if (isCircuitTripped()) return null;
    try {
      const raw = await redisClient.get(key);
      return deserialize(raw);
    } catch (err) {
      tripCircuit(err);
      return null;
    }
  },

  async set(key, value, options = {}) {
    if (isCircuitTripped()) return null;
    try {
      const payload = serialize(value);
      if (options.nx && options.ex != null) {
        return await redisClient.set(key, payload, 'EX', options.ex, 'NX');
      }
      if (options.ex != null) {
        return await redisClient.set(key, payload, 'EX', options.ex);
      }
      return await redisClient.set(key, payload);
    } catch (err) {
      tripCircuit(err);
      return null;
    }
  },

  async incr(key) {
    if (isCircuitTripped()) return null;
    try {
      return await redisClient.incr(key);
    } catch (err) {
      tripCircuit(err);
      return null;
    }
  },

  async decr(key) {
    if (isCircuitTripped()) return null;
    try {
      return await redisClient.decr(key);
    } catch (err) {
      tripCircuit(err);
      return null;
    }
  },

  async del(...keys) {
    if (!keys.length) return 0;
    if (isCircuitTripped()) return 0;
    try {
      return await redisClient.del(...keys);
    } catch (err) {
      tripCircuit(err);
      return 0;
    }
  },

  async expire(key, seconds) {
    if (isCircuitTripped()) return 0;
    try {
      return await redisClient.expire(key, seconds);
    } catch (err) {
      tripCircuit(err);
      return 0;
    }
  },

  async ping() {
    try {
      const res = await redisClient.ping();
      circuitOpen = false; // Reset circuit on successful ping
      return res;
    } catch (err) {
      tripCircuit(err);
      throw err;
    }
  },

  async keys(pattern) {
    if (isCircuitTripped()) return [];
    try {
      return await redisClient.keys(pattern);
    } catch (err) {
      tripCircuit(err);
      return [];
    }
  },

  async scan(cursor, options = {}) {
    if (isCircuitTripped()) return ['0', []];
    try {
      const match = options.match || '*';
      const count = options.count || 100;
      const start = cursor === '0' || cursor === 0 ? 0 : parseInt(cursor, 10);
      const [nextCursor, keys] = await redisClient.scan(start, 'MATCH', match, 'COUNT', count);
      return [String(nextCursor), keys];
    } catch (err) {
      tripCircuit(err);
      return ['0', []];
    }
  },

  pipeline() {
    return new RedisPipeline(redisClient);
  },
};

module.exports = redis;
