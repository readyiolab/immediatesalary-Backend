const db = require('../config/database');
const TABLES = require('../config/tables');
const distributedLock = require('../utils/infra/distributedLock');
const mandateService = require('../modules/kyc/services/mandateService');
const config = require('../config/dotenvConfig');

const LOCK_KEY = 'worker:mandateReconcilePass';

async function runMandateReconcilePass() {
  const provider = String(config.nachProvider || 'razorpay').toLowerCase();

  // Razorpay is production NACH — reconcile without Easebuzz AutoCollect.
  // Easebuzz path still requires AutoCollect live (legacy).
  if (provider !== 'razorpay') {
    if (!config.easebuzzAutoCollectEnabled || config.easebuzzAutoCollectMockMode) {
      return { skipped: true, reason: 'easebuzz_not_live' };
    }
  }

  const lockToken = await distributedLock.acquireLock(LOCK_KEY, 15 * 60 * 1000);
  if (!lockToken) return { skipped: true, reason: 'locked' };

  const results = { checked: 0, registered: 0, failed: 0, pending: 0, errors: 0, provider };
  try {
    const mandates = await db.queryAll(
      `SELECT id, loan_application_id
       FROM ${TABLES.MANDATE_REGISTRATIONS}
       WHERE provider = ?
         AND status IN ('initiated', 'pending', 'created', 'processing')
         AND loan_application_id IS NOT NULL
         AND created_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 14 DAY)
         AND (next_status_sync_at IS NULL OR next_status_sync_at <= UTC_TIMESTAMP())
         AND (status_sync_attempts IS NULL OR status_sync_attempts < 30)
       ORDER BY COALESCE(next_status_sync_at, created_at) ASC, id ASC
       LIMIT 25`,
      [provider]
    );

    for (const row of mandates || []) {
      try {
        const synced = await mandateService.refreshMandateStatus(row.loan_application_id);
        results.checked += 1;
        if (synced?.status === 'registered') results.registered += 1;
        else if (synced?.status === 'failed') results.failed += 1;
        else results.pending += 1;
      } catch (error) {
        results.checked += 1;
        results.errors += 1;
        console.error(
          `[MandateReconcileWorker] Mandate #${row.id} app=${row.loan_application_id} sync failed:`,
          error.message
        );
      }
    }
    return results;
  } finally {
    await distributedLock.releaseLock(LOCK_KEY, lockToken);
  }
}

let intervalHandle = null;

function startMandateReconcileWorker({ intervalMs } = {}) {
  const ms = intervalMs || parseInt(process.env.MANDATE_RECONCILE_INTERVAL_MS || String(2 * 60 * 1000), 10);
  const tick = () =>
    runMandateReconcilePass().catch((error) =>
      console.error('[MandateReconcileWorker] pass error:', error.message)
    );
  console.log(`[MandateReconcileWorker] Scheduling every ${ms}ms (provider=${config.nachProvider || 'razorpay'})`);
  setTimeout(tick, 25000);
  intervalHandle = setInterval(tick, ms);
  return intervalHandle;
}

function stopMandateReconcileWorker() {
  if (intervalHandle) clearInterval(intervalHandle);
  intervalHandle = null;
}

module.exports = { runMandateReconcilePass, startMandateReconcileWorker, stopMandateReconcileWorker };
