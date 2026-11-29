const db = require('../config/database');
const TABLES = require('../config/tables');
const distributedLock = require('../utils/infra/distributedLock');
const mandateService = require('../modules/kyc/services/mandateService');
const config = require('../config/dotenvConfig');

const LOCK_KEY = 'worker:mandateReconcilePass';

async function runMandateReconcilePass() {
  if (!config.easebuzzAutoCollectEnabled || config.easebuzzAutoCollectMockMode) {
    return { skipped: true, reason: 'easebuzz_not_live' };
  }

  const lockToken = await distributedLock.acquireLock(LOCK_KEY, 15 * 60 * 1000);
  if (!lockToken) return { skipped: true, reason: 'locked' };

  const results = { checked: 0, registered: 0, failed: 0, pending: 0, errors: 0 };
  try {
    const mandates = await db.queryAll(
      `SELECT id, loan_application_id
       FROM ${TABLES.MANDATE_REGISTRATIONS}
       WHERE provider = 'easebuzz'
         AND status IN ('initiated', 'pending')
         AND loan_application_id IS NOT NULL
         AND created_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 7 DAY)
         AND (next_status_sync_at IS NULL OR next_status_sync_at <= UTC_TIMESTAMP())
         AND status_sync_attempts < 20
       ORDER BY COALESCE(next_status_sync_at, created_at) ASC, id ASC
       LIMIT 20`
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
        console.error(`[MandateReconcileWorker] Mandate #${row.id} app=${row.loan_application_id} sync failed:`, error.message);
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
  const tick = () => runMandateReconcilePass()
    .catch((error) => console.error('[MandateReconcileWorker] pass error:', error.message));
  console.log(`[MandateReconcileWorker] Scheduling every ${ms}ms`);
  setTimeout(tick, 25000);
  intervalHandle = setInterval(tick, ms);
  return intervalHandle;
}

function stopMandateReconcileWorker() {
  if (intervalHandle) clearInterval(intervalHandle);
  intervalHandle = null;
}

module.exports = { runMandateReconcilePass, startMandateReconcileWorker, stopMandateReconcileWorker };
