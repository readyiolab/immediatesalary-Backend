const Redis = require('ioredis');
const { redisUrl } = require('../../config/dotenvConfig');

// Parse Redis credentials from URL if needed, or use separate env vars
// For Upstash/Redis, ioredis works well with the rediss:// or redis:// URL
const rawHost = process.env.REDIS_HOST || 'settling-emu-77774.upstash.io';
const cleanHost = rawHost.replace(/^https?:\/\//, '').replace(/\/.*$/, '').trim();
const isLocal = cleanHost === '127.0.0.1' || cleanHost === 'localhost';
const useTls = process.env.REDIS_TLS === 'true' || (!isLocal && (cleanHost.includes('upstash') || process.env.REDIS_TLS !== 'false'));
const password = process.env.REDIS_PASSWORD || process.env.UPSTASH_REDIS_REST_TOKEN || undefined;

const redisClient = new Redis({
    host: cleanHost,
    port: parseInt(process.env.REDIS_PORT, 10) || 6379,
    ...(password ? { password } : {}),
    ...(useTls ? { tls: {} } : {}),
    maxRetriesPerRequest: 1,
    commandTimeout: 1500,
    enableReadyCheck: false,
    retryStrategy: (times) => Math.min(times * 100, 3000),
});

redisClient.on('error', (err) => {
    console.error('[Redis Client] Error:', err.message);
});

redisClient.on('connect', () => {
    console.log('✅ Redis Client (ioredis) connected for Rate Limiting & Session Management');
});

module.exports = redisClient;
