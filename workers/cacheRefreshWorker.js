const cacheService = require('../services/infra/cacheService');
const bloomFilterAdvanced = require('../utils/identity/bloomFilterAdvanced');

// Configurable intervals for background tasks
const CONFIG = {
    // Flush buffered Write-Back persistent commits every 5 seconds
    WRITE_BACK_FLUSH_INTERVAL_MS: 5000, 
    // Synchronize and pre-warm Bloom Filters from Database every 15 minutes
    BLOOM_SYNC_INTERVAL_MS: 15 * 60 * 1000 
};

/**
 * Enterprise Background Cache Refresh & Protection Worker.
 * Offloads Write-Back persistent database flushing and automated Bloom filter 
 * indexing completely from main HTTP request execution threads.
 */
async function startCacheRefreshWorker() {
    console.log('🛡️ [CacheRefreshWorker] Initializing Enterprise Background Cache & Bloom Protection Daemon...');

    // --- Task 1: Immediate Startup Bloom Filter DB Pre-Warming ---
    try {
        await bloomFilterAdvanced.syncFromDatabase();
    } catch (err) {
        console.error('[CacheRefreshWorker] Initial Bloom filter database warming encountered an error:', err.message);
    }

    // --- Task 2: Periodic Scheduled Bloom Filter DB Synchronization ---
    setInterval(async () => {
        try {
            await bloomFilterAdvanced.syncFromDatabase();
        } catch (err) {
            console.error('[CacheRefreshWorker] Scheduled Bloom filter database sync exception:', err.message);
        }
    }, CONFIG.BLOOM_SYNC_INTERVAL_MS);

    console.log(`[*] Scheduled Bloom Filter pre-warming daemon task set to cycle every ${CONFIG.BLOOM_SYNC_INTERVAL_MS / 1000}s.`);

    // --- Task 3: Continuous Write-Back Deferred Queue Flushing ---
    setInterval(async () => {
        try {
            const flushedCount = await cacheService.flushWriteBackQueue();
            if (flushedCount > 0) {
                console.log(`✅ [CacheRefreshWorker] Successfully committed ${flushedCount} deferred write-back queue records to storage.`);
            }
        } catch (err) {
            console.error('[CacheRefreshWorker] Write-Back background queue flush iteration exception:', err.message);
        }
    }, CONFIG.WRITE_BACK_FLUSH_INTERVAL_MS);

    console.log(`[*] Continuous deferred Write-Back queue flush daemon listening with sweep frequency of ${CONFIG.WRITE_BACK_FLUSH_INTERVAL_MS}ms.`);
}

// Start immediately if executed as a standalone background micro-service process
if (require.main === module) {
    startCacheRefreshWorker().catch(err => {
        console.error('[CacheRefreshWorker] Standalone process fatal runtime execution error:', err);
    });
}

module.exports = { startCacheRefreshWorker };
