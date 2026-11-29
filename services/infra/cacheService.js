const NodeCache = require('node-cache');
const redisClient = require('../../utils/infra/redisClient');
const distributedLock = require('../../utils/infra/distributedLock');
const bloomFilterAdvanced = require('../../utils/identity/bloomFilterAdvanced');

// Instantiate localized L1 process memory cache (Caffeine equivalent for Node.js).
// Shields Redis Cluster from connection starvation during heavy Hot Key usage.
const l1Cache = new NodeCache({ 
    stdTTL: 60,          // Standard L1 retention in seconds
    checkperiod: 30,     // Pruning sweep interval
    useClones: false,    // High performance reference fetching
    maxKeys: 25000       // Generous capacity limit
});

// Buffer structure handling deferred asynchronous Write-Back persistent commits
const writeBackQueue = new Map();

// Global runtime execution metrics structure
const cacheMetrics = {
    l1Hits: 0,
    l2Hits: 0,
    misses: 0,
    writes: 0,
    writeBackQueued: 0,
    penetrationBlocked: 0
};

/**
 * Enterprise Unified CacheService Abstraction Layer.
 * Delivers robust Multi-Level Caching (L1/L2), Hot Key replicated salting,
 * Soft TTL Stale-While-Revalidate logical timers, and native workflows for
 * advanced caching patterns (Cache-Aside, Write-Through, Write-Back, Read-Through).
 */
class CacheService {
    constructor() {
        // Partition Hot Keys into 5 localized hash replicas to distribute read stress evenly
        this.saltShards = 5; 
    }

    /**
     * Extract full operational tracing metrics.
     * @returns {Object} Deep analytics output
     */
    getMetrics() {
        return {
            ...cacheMetrics,
            l1KeyCount: l1Cache.keys().length,
            l1Stats: l1Cache.getStats(),
            writeBackPending: writeBackQueue.size
        };
    }

    /**
     * Reinitialize runtime counters to pristine metrics states.
     */
    resetMetrics() {
        cacheMetrics.l1Hits = 0;
        cacheMetrics.l2Hits = 0;
        cacheMetrics.misses = 0;
        cacheMetrics.writes = 0;
        cacheMetrics.writeBackQueued = 0;
        cacheMetrics.penetrationBlocked = 0;
    }

    /**
     * Generates a randomized salted target key suffix for distributed hot reading.
     * @param {string} baseKey - Original base string
     * @returns {string} Salted target string
     */
    _getRandomSaltedKey(baseKey) {
        const randomSalt = Math.floor(Math.random() * this.saltShards) + 1;
        return `${baseKey}#s${randomSalt}`;
    }

    /**
     * Compiles all possible salted variants to apply uniform hot writing.
     * @param {string} baseKey - Original base string
     * @returns {Array<string>} List of replicated target keys
     */
    _getAllSaltedKeys(baseKey) {
        const keys = [];
        for (let i = 1; i <= this.saltShards; i++) {
            keys.push(`${baseKey}#s${i}`);
        }
        return keys;
    }

    /**
     * Multi-Level Lookup Engine incorporating Soft TTL Stale-While-Revalidate triggers.
     * 
     * @param {string} key - Lookup identifier
     * @param {Object} options - Lookup behaviors
     * @param {boolean} options.isHotKey - Instructs engine to query random salt shard
     * @param {Function} options.revalidateFetcher - Async DB function to refresh data smoothly
     * @param {number} options.softTtlMs - Logical stale threshold in milliseconds
     * @param {number} options.hardTtlSec - True physical backend expiration limit
     * @returns {Promise<any>} Data payload or undefined if completely missing
     */
    async get(key, options = {}) {
        const { isHotKey = false, revalidateFetcher = null, softTtlMs = 0, hardTtlSec = 300 } = options;
        const now = Date.now();

        // --- Step 1: L1 Process Memory Probe ---
        const l1Result = l1Cache.get(key);
        if (l1Result !== undefined) {
            cacheMetrics.l1Hits++;
            
            // Validate Soft TTL status (Stale-While-Revalidate trigger)
            if (softTtlMs > 0 && l1Result.cachedAt && (now - l1Result.cachedAt > softTtlMs)) {
                if (revalidateFetcher) {
                    this._triggerAsyncRevalidate(key, revalidateFetcher, hardTtlSec, isHotKey);
                }
            }
            
            // Discard early if it corresponds to an invalidation/Null cache marker
            if (l1Result && l1Result.__null_cache) return null;
            return l1Result.data;
        }

        // --- Step 2: L2 Remote Redis Probe ---
        const targetRedisKey = isHotKey ? this._getRandomSaltedKey(key) : key;
        try {
            const l2Raw = await redisClient.get(targetRedisKey);
            if (l2Raw) {
                cacheMetrics.l2Hits++;
                const parsed = JSON.parse(l2Raw);
                
                // Immediately mirror into L1 Cache layer to accelerate future sweeps
                l1Cache.set(key, parsed, Math.min(hardTtlSec, 60));

                // Process Soft TTL interval assessment
                if (softTtlMs > 0 && parsed.cachedAt && (now - parsed.cachedAt > softTtlMs)) {
                    if (revalidateFetcher) {
                        this._triggerAsyncRevalidate(key, revalidateFetcher, hardTtlSec, isHotKey);
                    }
                }

                if (parsed.__null_cache) return null;
                return parsed.data;
            }
        } catch (err) {
            console.error(`[CacheService] L2 Redis GET query failed for key ${key}:`, err.message);
            // Non-fatal network exceptions fallthrough to trigger standard Miss resolution
        }

        cacheMetrics.misses++;
        return undefined;
    }

    /**
     * Unified Multi-Level Persistence Method.
     * Integrates automatic Hot Key replication across shards and dynamic Null Response markers.
     * 
     * @param {string} key - Storage namespace
     * @param {any} value - Primary payload object
     * @param {Object} options - Write attributes
     * @param {number} options.ttlSec - Maximum duration limit
     * @param {boolean} options.isHotKey - Duplicate serialization across distinct salted hashes
     * @param {boolean} options.isNullCache - Explicit instructions marking state as missing
     * @returns {Promise<boolean>} Completion flag
     */
    async set(key, value, options = {}) {
        const { ttlSec = 300, isHotKey = false, isNullCache = false } = options;
        cacheMetrics.writes++;

        const isActualNull = isNullCache || value === null || value === undefined;
        const payload = {
            data: isActualNull ? null : value,
            cachedAt: Date.now(),
            __null_cache: isActualNull
        };

        const serialized = JSON.stringify(payload);
        // Short-lived TTL optimization (60s) to securely cycle invalid database keys
        const effectiveTtl = isActualNull ? Math.min(ttlSec, 60) : ttlSec; 

        // 1. Synchronize localized L1 layer
        l1Cache.set(key, payload, Math.min(effectiveTtl, 60));

        // 2. Flush to distributed L2 Redis structure
        try {
            if (isHotKey) {
                const saltKeys = this._getAllSaltedKeys(key);
                const pipeline = redisClient.pipeline();
                for (const sk of saltKeys) {
                    pipeline.set(sk, serialized, 'EX', effectiveTtl);
                }
                await pipeline.exec();
            } else {
                await redisClient.set(key, serialized, 'EX', effectiveTtl);
            }
            return true;
        } catch (err) {
            console.error(`[CacheService] L2 Redis SET commit failure on key ${key}:`, err.message);
            return false;
        }
    }

    /**
     * Background pipeline handling automated data refresh.
     * Decoupled completely from primary HTTP response threads.
     */
    _triggerAsyncRevalidate(key, fetcher, ttlSec, isHotKey) {
        console.log(`⚡ [Stale-While-Revalidate] Soft TTL triggered on -> ${key}. Spawning asynchronous refresh worker thread.`);
        // Protect background invocation concurrency via standard Coalescing locks
        distributedLock.coalesce(`revalidate:${key}`, async () => {
            try {
                const freshData = await fetcher();
                await this.set(key, freshData, { ttlSec, isHotKey });
            } catch (err) {
                console.error(`[Stale-While-Revalidate] Execution failure updating layer for ${key}:`, err.message);
            }
        }, 12000).catch(() => {});
    }

    /**
     * Advanced Cache-Aside Workflow Implementation.
     * Enforces complete end-to-end multi-layered protection: 
     * Probes Bloom Filter layer -> Inspects Multi-level cache -> Eliminates Cache Stampedes via Coalescing -> Saves state.
     * 
     * @param {string} key - Fully qualified namespace identifier
     * @param {Function} fetcher - Database fallback execution hook
     * @param {Object} options - Workflow rules configuration
     * @returns {Promise<any>} Materialized response object
     */
    async cacheAside(key, fetcher, options = {}) {
        const { 
            ttlSec = 300, 
            softTtlMs = 0, 
            isHotKey = false, 
            bloomNamespace = null, 
            bloomMemberId = null 
        } = options;

        // Step 1: Pre-validation Bloom Filter Barrier check
        if (bloomNamespace && bloomMemberId) {
            const mightExist = await bloomFilterAdvanced.exists(bloomNamespace, bloomMemberId);
            if (!mightExist) {
                cacheMetrics.penetrationBlocked++;
                console.log(`🛡️ [CachePenetration] Bloom filter intercepted and blocked non-existent DB querying: ${bloomNamespace} -> ${bloomMemberId}`);
                return null;
            }
        }

        // Step 2: Query multi-level cache array
        const cached = await this.get(key, { 
            isHotKey, 
            revalidateFetcher: fetcher, 
            softTtlMs, 
            hardTtlSec: ttlSec 
        });

        if (cached !== undefined) {
            return cached;
        }

        // Step 3: Resolving Cache Miss under complete Coalescing protection to crush Stampedes
        return distributedLock.coalesce(key, async () => {
            // Secondary read-check in case another worker cluster process just populated remote Redis
            const doubleCheck = await this.get(key, { isHotKey });
            if (doubleCheck !== undefined) return doubleCheck;

            // Optional explicit distributed lock barrier for multi-instance distributed workers
            const lockToken = await distributedLock.acquireLock(key, 5000);
            
            try {
                const freshData = await fetcher();
                // Persist valid records or short-lived null response markers
                await this.set(key, freshData, { 
                    ttlSec, 
                    isHotKey, 
                    isNullCache: freshData === null || freshData === undefined 
                });
                return freshData;
            } finally {
                if (lockToken) {
                    await distributedLock.releaseLock(key, lockToken);
                }
            }
        });
    }

    /**
     * Write-Through Strategy Implementation.
     * Synchronously commits structural updates to absolute backend storage, 
     * then refreshes immediate Cache state buffers atomically.
     */
    async writeThrough(key, writePayload, writerCallback, options = {}) {
        const { ttlSec = 300, isHotKey = false } = options;
        
        // 1. Commit straight to primary datastores
        const dbResult = await writerCallback(writePayload);
        
        // 2. Synchronize all associated Cache nodes immediately
        await this.set(key, dbResult || writePayload, { ttlSec, isHotKey });
        
        return dbResult;
    }

    /**
     * Write-Back Strategy Implementation (Write Behind).
     * Eliminates DB write blocks: instantly updates cache and places persistent database writes
     * into an async background deferred execution flush array.
     */
    async writeBack(key, writePayload, writerOptions = {}) {
        const { ttlSec = 3600, isHotKey = false, dbWriter = null } = writerOptions;
        if (!dbWriter) throw new Error('WriteBack strategy requires a valid dbWriter handler.');

        // 1. Apply instant state memory updates
        await this.set(key, writePayload, { ttlSec, isHotKey });

        // 2. Record update payload inside internal buffer pool
        cacheMetrics.writeBackQueued++;
        writeBackQueue.set(key, {
            payload: writePayload,
            writer: dbWriter,
            timestamp: Date.now()
        });

        console.log(`⚡ [WriteBack] High-speed dynamic non-blocking write deferred for cache key -> ${key}`);
        return true;
    }

    /**
     * Flushes buffered Write-Back queue. Scheduled automatically by background tasks.
     * @returns {Promise<number>} Flushed record sum
     */
    async flushWriteBackQueue() {
        if (writeBackQueue.size === 0) return 0;
        console.log(`🧹 [WriteBack] Executing async background flush committing ${writeBackQueue.size} pending queue entries to persistent store...`);
        
        let flushed = 0;
        for (const [key, record] of writeBackQueue.entries()) {
            try {
                await record.writer(record.payload);
                writeBackQueue.delete(key);
                flushed++;
            } catch (err) {
                console.error(`❌ [WriteBack] Deferred synchronization exception on key ${key}:`, err.message);
                // Retain inside map to permit automatic handling during subsequent scheduler iterations
            }
        }
        return flushed;
    }

    /**
     * Read-Through Pattern Wrapper.
     * Abstracted cleanly to map transparently onto highly available Cache-Aside flow.
     */
    async readThrough(key, fetcherCallback, options = {}) {
        return this.cacheAside(key, fetcherCallback, options);
    }

    /**
     * Secure multi-level Cache Invalidation routine.
     * Purges target namespaces from local Node in-memory Maps and all Redis salt mappings atomically.
     */
    async invalidate(key, isHotKey = false) {
        l1Cache.del(key);
        try {
            if (isHotKey) {
                const keys = this._getAllSaltedKeys(key);
                await redisClient.del(...keys);
            } else {
                await redisClient.del(key);
            }
            return true;
        } catch (err) {
            console.error(`[CacheService] Distributed invalidation failure targeting ${key}:`, err.message);
            return false;
        }
    }

    /**
     * Clear cache keys by pattern using SCAN
     */
    async clearPattern(pattern) {
        l1Cache.flushAll();
        try {
            let cursor = '0';
            do {
                const [nextCursor, keys] = await redisClient.scan(cursor, 'MATCH', pattern, 'COUNT', 100);
                cursor = String(nextCursor);
                if (keys && keys.length > 0) {
                    await redisClient.del(...keys);
                }
            } while (cursor !== '0');
            return true;
        } catch (err) {
            console.error(`[CacheService] Clear pattern error for '${pattern}':`, err.message);
            return false;
        }
    }
}

module.exports = new CacheService();
