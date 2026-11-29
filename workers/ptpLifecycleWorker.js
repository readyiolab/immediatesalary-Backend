const distributedLock = require('../utils/infra/distributedLock');
const collectionService = require('../modules/collection/services/collectionService');

/**
 * Auto-resolve pending PTPs once their promise date has passed:
 * kept when verified payment covers the promise, otherwise broken.
 */
async function runPtpLifecyclePass() {
  const lockToken = await distributedLock.acquireLock('worker:ptpLifecycle', 120000);
  if (!lockToken) {
    console.log('[PtpLifecycleWorker] Lock not acquired — another instance is running');
    return { skipped: true };
  }

  try {
    const result = await collectionService.processExpiredPendingPtps();
    if (result.checked > 0) {
      console.log(
        `[PtpLifecycleWorker] checked=${result.checked} kept=${result.kept} broken=${result.broken} errors=${result.errors}`
      );
    }
    return result;
  } finally {
    await distributedLock.releaseLock('worker:ptpLifecycle', lockToken);
  }
}

let intervalHandle = null;

// Hourly by default so expired promises are resolved soon after midnight; each pass is idempotent.
function startPtpLifecycleWorker({ intervalMs } = {}) {
  const ms = intervalMs || parseInt(process.env.PTP_LIFECYCLE_INTERVAL_MS || String(60 * 60 * 1000), 10);
  console.log(`[PtpLifecycleWorker] Scheduling every ${ms}ms`);

  setTimeout(() => {
    runPtpLifecyclePass().catch((e) => console.error('[PtpLifecycleWorker] pass error:', e.message));
  }, 20000);

  intervalHandle = setInterval(() => {
    runPtpLifecyclePass().catch((e) => console.error('[PtpLifecycleWorker] pass error:', e.message));
  }, ms);

  return intervalHandle;
}

function stopPtpLifecycleWorker() {
  if (intervalHandle) clearInterval(intervalHandle);
  intervalHandle = null;
}

module.exports = {
  startPtpLifecycleWorker,
  stopPtpLifecycleWorker,
  runPtpLifecyclePass,
};
