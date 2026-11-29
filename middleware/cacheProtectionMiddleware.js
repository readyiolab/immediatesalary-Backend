const cacheService = require('../services/infra/cacheService');
const bloomFilterAdvanced = require('../utils/identity/bloomFilterAdvanced');

/**
 * Enterprise Reusable Cache Protection Middleware.
 * Applies comprehensive REST barrier protection guarding against Cache Penetration,
 * Thundering Herd Cache Stampedes, and High Load Hot Key bottlenecking.
 * 
 * Execution Lifecycle:
 * Client Request -> Pre-Validation Bloom Interception -> Multi-Tiered Cache Access -> 
 * Upstream Route/DB Execution -> Automated Persistence Hooking (ingests valid states or short-TTL Null blocks).
 */
const cacheProtectionMiddleware = (options = {}) => {
    const {
        paramName = 'id',       // Route identification property parsed from params/query
        bloomNamespace = null,  // Corresponding static entity target mapping inside BloomFilterAdvanced
        ttlSec = 300,           // Standard valid data persistence window
        softTtlMs = 0,          // Logical refresh interval triggering stale-while-revalidate threads
        isHotKey = false,       // Ingests load patterns via localized salt suffix targets
        keyPrefix = 'route'     // Scoped functional prefix for generated memory keys
    } = options;

    return async (req, res, next) => {
        // Enforce cache patterns strictly on idempotent read-only flows
        if (req.method !== 'GET') return next();

        // Locate targeted entity key parameter
        const memberId = req.params[paramName] || req.query[paramName];
        if (!memberId) return next(); 

        const cleanId = String(memberId).trim().toLowerCase();

        // --- Stage 1: Bloom Filter Penetration Protection Check ---
        if (bloomNamespace) {
            const mightExist = await bloomFilterAdvanced.exists(bloomNamespace, cleanId);
            if (!mightExist) {
                console.log(`🛡️ [CachePenetration] Interception Active: Target key '${cleanId}' validated absent in namespace '${bloomNamespace}'. Discarding request.`);
                res.setHeader('X-Cache-Lookup', 'Blocked-BloomFilter');
                return res.status(404).json({
                    success: false,
                    error: 'Record Unavailable',
                    message: 'Requested record is verified non-existent at structural ingress layer.'
                });
            }
        }

        // Establish fully qualified cache index pointer
        const baseRouteSegment = req.originalUrl.split('?')[0]; 
        const cacheKey = `cache:adv:${keyPrefix}:${baseRouteSegment}:${cleanId}`;

        try {
            // --- Stage 2: Access Unified Multi-Level Cache Service ---
            const cachedPayload = await cacheService.get(cacheKey, {
                isHotKey,
                softTtlMs,
                hardTtlSec: ttlSec
            });

            // Resolve early upon Cache Hit
            if (cachedPayload !== undefined) {
                res.setHeader('X-Cache', 'HIT-AdvCache');
                return res.status(200).json(cachedPayload);
            }

            // --- Stage 3: Hook Outbound Processing Pipeline for DB Inspection ---
            res.setHeader('X-Cache', 'MISS');
            const originalJson = res.json;

            // Proxy response framework hook capturing database materialization payload
            res.json = function (bodyPayload) {
                // Return context control immediately to ensure zero multi-call reference collisions
                res.json = originalJson;

                // Inspect structure to determine appropriate downstream state cache strategies
                const isMissingState = res.statusCode === 404 || 
                                       bodyPayload === null || 
                                       bodyPayload === undefined || 
                                       (typeof bodyPayload === 'object' && Object.keys(bodyPayload).length === 0) ||
                                       (bodyPayload && bodyPayload.success === false && res.statusCode >= 400);

                if (isMissingState) {
                    // Dynamic Null Caching Protection: allocate short-lived TTL markers (60s)
                    // Prevents non-existent data loops from bombarding backend storage servers
                    console.log(`⚠️ [CachePenetration] Database read miss registered for -> '${cleanId}'. Caching short-lived Null Response block.`);
                    cacheService.set(cacheKey, null, {
                        ttlSec: 60, // Enforce rapid recovery to ensure freshly allocated database IDs populate correctly
                        isHotKey,
                        isNullCache: true
                    }).catch(() => {});
                } else if (res.statusCode === 200 && bodyPayload) {
                    // Persist valid entity payload into unified caches
                    cacheService.set(cacheKey, bodyPayload, {
                        ttlSec,
                        isHotKey,
                        isNullCache: false
                    }).catch(() => {});
                }

                // Finalize downstream caller resolution
                return originalJson.call(this, bodyPayload);
            };

            next();
        } catch (err) {
            console.error('[CacheProtectionMiddleware] Middleware processing lifecycle exception:', err.message);
            next(); 
        }
    };
};

module.exports = cacheProtectionMiddleware;
