const db = require('../config/database');
const TABLES = require('../config/tables');
const distributedLock = require('../utils/infra/distributedLock');
const { isDigitapAaLive } = require('../services/digitap/digitapAaMode');
const { syncAaSession } = require('../modules/credit-decision/services/aaSessionSync');

/**
 * Re-check Digitap AA sessions that may have completed without a usable webhook,
 * so bank data lands even when nobody has the application open.
 */
async function runAaReconcilePass() {
  if (!isDigitapAaLive()) return { skipped: true, reason: 'aa_not_live' };

  const lockToken = await distributedLock.acquireLock('worker:aaReconcilePass', 110000);
  if (!lockToken) return { skipped: true, reason: 'locked' };

  const results = { checked: 0, ready: 0, resumed: 0, errors: 0 };
  try {
    const rows = await db.queryAll(
      `SELECT * FROM ${TABLES.AA_CONSENT_SESSIONS}
       WHERE provider_request_id IS NOT NULL
         AND initiated_at >= (NOW() - INTERVAL 24 HOUR)
         AND (
           status IN ('pending', 'in_progress')
           OR (status IN ('granted', 'report_ready') AND raw_report_json IS NULL)
         )
       ORDER BY id DESC
       LIMIT 100`
    );

    // Lazy require: creditDecisionService pulls in the whole credit-decision graph
    const { handleAaSessionReady } = require('../modules/credit-decision/services/creditDecisionService');

    for (const session of rows || []) {
      try {
        const res = await syncAaSession(session, { force: true });
        results.checked += 1;
        if (res.becameGranted || res.reportFetched) {
          results.ready += 1;
          const ready = await handleAaSessionReady(res.session);
          if (ready?.resumed) results.resumed += 1;
          console.log(
            `[AaReconcileWorker] Session ${session.id} app=${session.loan_application_id} → ${res.session.status}`
          );
        }
      } catch (err) {
        results.errors += 1;
        console.error(`[AaReconcileWorker] Session ${session.id} failed:`, err.message);
      }
    }
    return results;
  } finally {
    await distributedLock.releaseLock('worker:aaReconcilePass', lockToken);
  }
}

let intervalHandle = null;

async function startAaReconcileWorker({ intervalMs } = {}) {
  const ms = intervalMs || parseInt(process.env.AA_RECONCILE_INTERVAL_MS || String(2 * 60 * 1000), 10);
  console.log(`[AaReconcileWorker] Scheduling every ${ms}ms`);

  const tick = () =>
    runAaReconcilePass().catch((e) => console.error('[AaReconcileWorker] pass error:', e.message));

  setTimeout(tick, 20000);
  intervalHandle = setInterval(tick, ms);
  return intervalHandle;
}

function stopAaReconcileWorker() {
  if (intervalHandle) clearInterval(intervalHandle);
  intervalHandle = null;
}

module.exports = {
  startAaReconcileWorker,
  stopAaReconcileWorker,
  runAaReconcilePass,
};
