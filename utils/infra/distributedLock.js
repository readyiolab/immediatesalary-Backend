const redisClient = require('./redisClient');
const crypto = require('crypto');
const EventEmitter = require('events');

// Global event emitter for request coalescing within the process
const coalescingEmitter = new EventEmitter();
// Increase max listeners to prevent memory leak warnings under high load stampedes
coalescingEmitter.setMaxListeners(5000);

// Keep track of active requests currently fetching data for a key locally
const activeFetches = new Map();

/**
 * Enterprise Distributed Lock & Request Coalescing Helper
 * Protects against Cache Stampede / Thundering Herd scenarios.
 */
const distributedLock = {
    /**
     * Acquire a distributed lock using Redis SETNX with automatic TTL.
     * Prevents multiple nodes/workers from querying the DB simultaneously for an expired key.
     * 
     * @param {string} resourceKey - Unique identifier for the locked resource
     * @param {number} ttlMs - Lock auto-expiration time in milliseconds (default 5000ms)
     * @returns {Promise<string|null>} Unique lockToken if successfully acquired, null otherwise
     */
    async acquireLock(resourceKey, ttlMs = 5000) {
        const lockKey = `lock:${resourceKey}`;
        const lockToken = crypto.randomUUID();
        
        try {
            // PX = milliseconds TTL, NX = set only if key does not exist
            const result = await redisClient.set(lockKey, lockToken, 'PX', ttlMs, 'NX');
            if (result === 'OK') {
                return lockToken;
            }
            return null;
        } catch (err) {
            console.error(`[DistributedLock] Error acquiring lock for ${resourceKey}:`, err.message);
            // Graceful fallback: return null so the application treats it as lock unavailable
            return null;
        }
    },

    /**
     * Release the distributed lock safely using a custom Lua script.
     * Ensures atomic verification that the current value matches our unique lockToken
     * before deletion, preventing accidental removal of locks re-acquired by other workers.
     * 
     * @param {string} resourceKey - Unique identifier for the locked resource
     * @param {string} lockToken - The unique token returned by acquireLock
     * @returns {Promise<boolean>} True if lock was successfully released, false otherwise
     */
    async releaseLock(resourceKey, lockToken) {
        if (!lockToken) return false;
        const lockKey = `lock:${resourceKey}`;
        
        // Lua script ensures atomicity: get and delete only if match
        const script = `
            if redis.call("get", KEYS[1]) == ARGV[1] then
                return redis.call("del", KEYS[1])
            else
                return 0
            end
        `;
        
        try {
            const result = await redisClient.eval(script, 1, lockKey, lockToken);
            return result === 1;
        } catch (err) {
            console.error(`[DistributedLock] Error releasing lock for ${resourceKey}:`, err.message);
            return false;
        }
    },

    /**
     * Request Coalescing Mechanism:
     * Ensures that multiple simultaneous incoming requests for the same missing/expired key
     * within this instance do not duplicate database or remote lock operations.
     * Subsequent requests dynamically subscribe to the outcome of the primary request.
     * 
     * @param {string} key - Unique caching or computation key
     * @param {Function} fetcher - Async function performing the actual DB retrieval
     * @param {number} timeoutMs - Maximum milliseconds waiting requests will pause
     * @returns {Promise<any>} Coalesced data result
     */
    async coalesce(key, fetcher, timeoutMs = 15000) {
        // 1. Check if an active retrieval is already in progress for this key
        if (activeFetches.has(key)) {
            console.log(`🔄 [Coalescing] Thundering herd mitigated: Request waiting for active fetch on key -> ${key}`);
            return new Promise((resolve, reject) => {
                const timer = setTimeout(() => {
                    coalescingEmitter.removeListener(`done:${key}`, onDone);
                    reject(new Error(`Request coalescing timed out waiting for key: ${key}`));
                }, timeoutMs);

                const onDone = ({ error, data }) => {
                    clearTimeout(timer);
                    if (error) reject(error);
                    else resolve(data);
                };

                coalescingEmitter.once(`done:${key}`, onDone);
            });
        }

        // 2. Register this request as the primary fetcher
        activeFetches.set(key, true);

        try {
            const data = await fetcher();
            // Broadcast successful data payload to all waiting concurrent requests
            coalescingEmitter.emit(`done:${key}`, { error: null, data });
            return data;
        } catch (error) {
            // Broadcast failure so waiting requests don't hang indefinitely
            coalescingEmitter.emit(`done:${key}`, { error, data: null });
            throw error;
        } finally {
            // Clean up fetch state immediately
            activeFetches.delete(key);
        }
    }
};

module.exports = distributedLock;
