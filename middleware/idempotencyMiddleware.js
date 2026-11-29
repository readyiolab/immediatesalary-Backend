const redis = require('../utils/infra/redis');
const moment = require('moment');

/**
 * Idempotency Middleware (Redis-backed)
 * Prevents duplicate processing of the same request using an Idempotency-Key header.
 */
const idempotencyMiddleware = async (req, res, next) => {
    // Only apply to write operations (POST, PUT, DELETE, PATCH)
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
        return next();
    }

    const idempotencyKey = req.headers['idempotency-key'] || req.headers['x-idempotency-key'];

    // If no key provided, continue normally
    if (!idempotencyKey) {
        return next();
    }

    const redisKey = `idempotency:${idempotencyKey}`;

    try {
        // 1. Check if this key has already been processed (Redis GET)
        const cachedResponse = await redis.get(redisKey);

        if (cachedResponse) {
            console.log(`[Idempotency] Key hit (Redis): ${idempotencyKey}. Returning cached response.`);

            // Return the cached response
            return res.status(cachedResponse.status).json({
                ...cachedResponse.body,
                _idempotent: true,
                _original_request_time: cachedResponse.created_at
            });
        }

        // 2. Intercept the original res.json to store the result before sending
        const originalJson = res.json;
        res.json = function (body) {
            // Restore original json function
            res.json = originalJson;

            // Cache 2xx and 4xx, but not 5xx
            if (res.statusCode >= 200 && res.statusCode < 500) {
                const responseData = {
                    status: res.statusCode,
                    body: body,
                    created_at: new Date().toISOString()
                };

                // Store in Redis with 24-hour TTL (86400 seconds)
                redis.set(redisKey, responseData, { ex: 86400 })
                    .catch(err => console.error('[Idempotency] Redis Storage Error:', err));
            }

            return originalJson.call(this, body);
        };

        next();
    } catch (err) {
        console.error('[Idempotency] Middleware Error:', err);
        next(); // Fallback: continue even if Redis fails
    }
};

module.exports = idempotencyMiddleware;
