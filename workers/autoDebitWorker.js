const db = require('../config/database');
const TABLES = require('../config/tables');
const distributedLock = require('../utils/infra/distributedLock');
const mandateService = require('../modules/kyc/services/mandateService');
const enachCollectionSettingsService = require('../modules/kyc/services/enachCollectionSettingsService');
const moment = require('moment');
const { indiaTodayISO } = require('../utils/date/indiaCalendar');

/**
 * Add N working days (Mon–Fri) to a date.
 */
function addWorkingDays(start, days) {
  let d = moment(start).startOf('day');
  let left = days;
  while (left > 0) {
    d = d.add(1, 'day');
    const dow = d.day(); // 0 Sun … 6 Sat
    if (dow !== 0 && dow !== 6) left -= 1;
  }
  return d;
}

/**
 * Present Easebuzz eNACH auto-debits for:
 *  - EMIs due in T+N working days (configurable), and
 *  - calendar-overdue pending EMIs (due_date < today),
 * then poll AutoCollect presentment status for settlement.
 *
 * New presents respect collection mode, auto_enabled emergency stop, and IST cutoffs.
 * Settlement polling always runs for already-submitted EBDR presentments.
 */
async function runAutoDebitPass(options = {}) {
  const lockToken = await distributedLock.acquireLock('worker:autoDebitPass', 120000);
  if (!lockToken) {
    console.log('[AutoDebitWorker] Lock not acquired — another instance is running');
    return { skipped: true };
  }

  try {
    const settings = await enachCollectionSettingsService.getSettings();
    // forcePresent (Run Now) bypasses IST cutoffs only — never emergency-stop / mode=manual
    const forcePresent = options.forcePresent === true;
    const withinCutoff =
      forcePresent || enachCollectionSettingsService.isWithinCutoffWindow(settings);
    const autoAllowed = enachCollectionSettingsService.canAutoPresent(settings);

    const advanceDays = Math.max(0, Number(settings.advance_window_working_days) || 2);
    const targetDate = addWorkingDays(moment(), advanceDays).format('YYYY-MM-DD');
    const today = indiaTodayISO();

    const results = {
      presented: 0,
      settled: 0,
      failed: 0,
      skippedPresent: false,
      skipReason: null,
      targetDate,
      settings: {
        collection_mode: settings.collection_mode,
        auto_enabled: settings.auto_enabled,
        cutoff_morning: settings.cutoff_morning,
        cutoff_evening: settings.cutoff_evening,
        advance_window_working_days: advanceDays,
      },
      errors: [],
    };

    let rows = [];
    if (!autoAllowed) {
      results.skippedPresent = true;
      results.skipReason =
        settings.collection_mode === 'manual'
          ? 'collection_mode_manual'
          : 'auto_disabled';
      console.log(`[AutoDebitWorker] Skipping new presents (${results.skipReason}); settlement poll continues`);
    } else if (!withinCutoff) {
      results.skippedPresent = true;
      results.skipReason = 'outside_cutoff_window';
      console.log(
        `[AutoDebitWorker] Outside IST cutoffs ${settings.cutoff_morning}/${settings.cutoff_evening}; settlement poll continues`
      );
    } else {
      console.log(
        `[AutoDebitWorker] Presenting Easebuzz debits for due_date=${targetDate} and overdue before ${today}`
      );

      rows = await db.queryAll(
        `SELECT r.id AS repayment_id, r.loan_application_id, r.amount, r.due_date, r.status
         FROM ${TABLES.REPAYMENTS} r
         INNER JOIN ${TABLES.MANDATE_REGISTRATIONS} m
           ON m.loan_application_id = r.loan_application_id
          AND m.status = 'registered'
          AND m.provider = 'easebuzz'
         INNER JOIN ${TABLES.LOAN_APPLICATIONS} la
           ON la.id = r.loan_application_id
          AND la.application_status = 'disbursed'
         WHERE r.status IN ('pending', 'overdue', 'under_review')
           AND (
             DATE(r.due_date) = ?
             OR DATE(r.due_date) < ?
           )
           AND (r.payment_gateway IS NULL OR r.transaction_id IS NULL
                OR r.transaction_id NOT LIKE 'EBDR%')
           AND NOT EXISTS (
             SELECT 1 FROM ${TABLES.PAYMENT_TRANSACTIONS} pt
             WHERE pt.repayment_id = r.id
               AND pt.txn_type = 'auto_debit'
               AND pt.status IN ('initiating', 'initiated', 'verifying', 'accepted')
           )
         ORDER BY r.due_date ASC, r.id ASC
         LIMIT 200`,
        [targetDate, today]
      );

      for (const row of rows || []) {
        const itemLock = await distributedLock.acquireLock(`autodebit:repay:${row.repayment_id}`, 60000);
        if (!itemLock) continue;
        try {
          await mandateService.presentDebit(row.repayment_id, {
            initiationMode: 'automatic',
            initiatedBy: 'system',
            settings,
          });
          results.presented += 1;
          console.log(`[AutoDebitWorker] Presented Easebuzz debit for repayment #${row.repayment_id}`);
        } catch (err) {
          results.failed += 1;
          results.errors.push({ repaymentId: row.repayment_id, error: err.message });
          console.error(`[AutoDebitWorker] Failed repayment #${row.repayment_id}:`, err.message);
        } finally {
          await distributedLock.releaseLock(`autodebit:repay:${row.repayment_id}`, itemLock);
        }
      }
    }

    // Poll in-flight Easebuzz debits for settlement (always)
    const pendingDebits = await db.queryAll(
      `SELECT r.id AS repayment_id
       FROM ${TABLES.REPAYMENTS} r
       WHERE r.status IN ('pending', 'overdue')
         AND r.payment_gateway = 'easebuzz'
         AND r.transaction_id LIKE 'EBDR%'
       ORDER BY r.id ASC
       LIMIT 200`
    );

    for (const row of pendingDebits || []) {
      try {
        const out = await mandateService.settleDebitIfComplete(row.repayment_id);
        if (out?.settled) {
          results.settled += 1;
          console.log(`[AutoDebitWorker] Settled Easebuzz debit for repayment #${row.repayment_id}`);
        }
      } catch (err) {
        console.error(`[AutoDebitWorker] Settle poll failed #${row.repayment_id}:`, err.message);
      }
    }

    return { count: (rows || []).length, ...results };
  } finally {
    await distributedLock.releaseLock('worker:autoDebitPass', lockToken);
  }
}

let intervalHandle = null;

function startAutoDebitWorker({ intervalMs } = {}) {
  // Interval is poll cadence (settle + cutoff window checks). Default 15 minutes.
  const ms =
    intervalMs ||
    parseInt(process.env.AUTO_DEBIT_INTERVAL_MS || String(15 * 60 * 1000), 10);
  console.log(`[AutoDebitWorker] Scheduling every ${ms}ms (cutoff-gated presents + settle poll)`);

  setTimeout(() => {
    runAutoDebitPass().catch((e) => console.error('[AutoDebitWorker] pass error:', e.message));
  }, 15000);

  intervalHandle = setInterval(() => {
    runAutoDebitPass().catch((e) => console.error('[AutoDebitWorker] pass error:', e.message));
  }, ms);

  return intervalHandle;
}

function stopAutoDebitWorker() {
  if (intervalHandle) clearInterval(intervalHandle);
  intervalHandle = null;
}

module.exports = {
  startAutoDebitWorker,
  stopAutoDebitWorker,
  runAutoDebitPass,
  addWorkingDays,
};
