const db = require('../../config/database');

const BATCH_FLUSH_INTERVAL_MS = 3000;
const BATCH_FLUSH_SIZE = 50;

let logQueue = [];
let flushTimer = null;
let isFlushing = false;

/**
 * Flush queued activity logs to database in a single bulk INSERT query.
 */
async function flushLogs() {
    if (isFlushing || logQueue.length === 0) return;
    
    isFlushing = true;
    const batchToFlush = logQueue.splice(0, logQueue.length);

    try {
        const placeholders = batchToFlush.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ');
        const values = [];

        batchToFlush.forEach(item => {
            values.push(
                item.user_id,
                item.activity_type,
                item.endpoint,
                item.method,
                item.ip_address,
                item.user_agent,
                item.location,
                item.status_code,
                item.response_time
            );
        });

        const sql = `INSERT INTO tbl_user_activity_logs 
            (user_id, activity_type, endpoint, method, ip_address, user_agent, location, status_code, response_time) 
            VALUES ${placeholders}`;

        await db.queryAll(sql, values);
    } catch (err) {
        console.error('[ActivityLogger] Failed to flush activity log batch:', err.message);
        // Put failed items back into queue head if queue isn't overflowed (max 500 safety limit)
        if (logQueue.length < 500) {
            logQueue.unshift(...batchToFlush);
        }
    } finally {
        isFlushing = false;
    }
}

// Start background periodic flush timer
flushTimer = setInterval(() => {
    flushLogs().catch(err => console.error('[ActivityLogger] Periodic flush error:', err.message));
}, BATCH_FLUSH_INTERVAL_MS);

// Allow timer to not block Node event loop exit
if (flushTimer && flushTimer.unref) {
    flushTimer.unref();
}

/**
 * Log user activity to the database
 * Queues logs in memory and flushes asynchronously in bulk.
 * @param {Object} data 
 */
function logUserActivity({
    userId,
    activityType,
    endpoint = null,
    method = null,
    ipAddress,
    userAgent = null,
    location = null,
    statusCode = null,
    responseTime = null
}) {
    try {
        logQueue.push({
            user_id: userId,
            activity_type: activityType,
            endpoint,
            method,
            ip_address: ipAddress,
            user_agent: userAgent,
            location,
            status_code: statusCode,
            response_time: responseTime
        });

        if (logQueue.length >= BATCH_FLUSH_SIZE) {
            setImmediate(() => flushLogs().catch(() => {}));
        }
        return Promise.resolve();
    } catch (err) {
        console.error('[ActivityLogger] Error queueing activity log:', err);
        return Promise.resolve();
    }
}

module.exports = {
    logUserActivity,
    flushLogs
};

