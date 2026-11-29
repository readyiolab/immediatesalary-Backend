const { logUserActivity } = require('../utils/notification/activityLogger');

/**
 * Middleware to track user API activity
 * Logs endpoint, method, IP, user agent, status code and response time.
 */
function trackUserActivity(req, res, next) {
    // Only track authenticated customers
    if (!req.user || !req.user.userId || req.user.isAdmin) {
        return next();
    }

    // Skip read-only GETs — dashboard/polling would otherwise write on every request (~50–150ms each)
    if (req.method === 'GET') {
        return next();
    }

    const startTime = Date.now();

    // Intercept response finish
    res.on('finish', () => {
        const responseTime = Date.now() - startTime;

        logUserActivity({
            userId: req.user.userId,
            activityType: 'api_call',
            endpoint: req.path,
            method: req.method,
            ipAddress: req.ip || req.socket?.remoteAddress,
            userAgent: req.headers['user-agent'],
            statusCode: res.statusCode,
            responseTime: responseTime
        });
    });

    next();
}

module.exports = trackUserActivity;
