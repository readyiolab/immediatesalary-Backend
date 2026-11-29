/**
 * Digitap AA session sync — statuscheck → monotonic status update → report retrieval.
 * Shared by the admin/customer status endpoints, the webhook and the reconcile worker.
 */
const config = require('../../../config/dotenvConfig');
const digitapBankDataService = require('../../../services/account-aggregator/digitapBankDataService');
const {
  applyMappedStatus,
  updateAaSession,
  getAaSessionById,
  getRecentAaSessions,
  pickEffectiveSession,
  READY_SESSION_STATUSES,
} = require('./aaConsentService');

const LATEST_MIN_INTERVAL_MS = 4000;
const OLDER_MIN_INTERVAL_MS = 30000;
const REPORT_RETRY_MIN_INTERVAL_MS = 20000;
const OLDER_SESSION_POLL_WINDOW_MS = 48 * 60 * 60 * 1000;
const FOLLOW_UP_DELAYS_MS = [15000, 45000, 120000];
const MAX_TRACKED_SESSIONS = 5000;

const lastStatusCheckAt = new Map();
const lastReportAttemptAt = new Map();

function remember(map, key, value) {
  if (map.size >= MAX_TRACKED_SESSIONS) {
    const oldest = map.keys().next().value;
    map.delete(oldest);
  }
  map.set(key, value);
}

function lowerStatus(session) {
  return String(session?.status || '').toLowerCase();
}

function isGrantedLike(session) {
  return READY_SESSION_STATUSES.includes(lowerStatus(session));
}

function hasReport(session) {
  return (
    Boolean(session?.raw_report_json) ||
    Number(session?.has_report_json) === 1 ||
    lowerStatus(session) === 'report_ready'
  );
}

function reportBlobMissing(session) {
  return !session?.raw_report_json && Number(session?.has_report_json) !== 1;
}

function getLastCheckedAt(sessionId) {
  const ms = lastStatusCheckAt.get(sessionId);
  return ms ? new Date(ms).toISOString() : null;
}

function parseJson(value) {
  if (!value) return null;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

/** Attempt summary (newest last) from the stored statuscheck payload. */
function attemptsFromSession(session) {
  const raw = parseJson(session?.raw_status_json);
  const list = raw?.txn_status || raw?.model?.txn_status || [];
  if (!Array.isArray(list) || !list.length) return [];
  return digitapBankDataService.mapTxnStatusToConsent(list).attempts.slice(-5);
}

async function retrieveAndStoreReport(session) {
  let s = session;
  let txnId = s.provider_txn_id;
  if (!txnId) {
    const statusResult = await digitapBankDataService.statusCheck(s.provider_request_id);
    const mapped = digitapBankDataService.mapTxnStatusToConsent(statusResult.txnStatus);
    s = await applyMappedStatus(s, mapped, statusResult.raw || {});
    txnId = mapped.localStatus === 'granted' ? mapped.txnId : s.provider_txn_id;
  }
  if (!txnId) return { session: s, fetched: false };

  const report = await digitapBankDataService.retrieveReport(txnId);
  const rawJson = JSON.stringify(report.raw || report.report);
  const patch = {
    raw_report_json: rawJson,
    report_fetched_at: new Date(),
    status: 'report_ready',
    provider_txn_id: txnId,
  };
  await updateAaSession(s.id, patch);
  return { session: { ...s, ...patch }, fetched: true };
}

/**
 * Sync one session with Digitap. Never throws.
 * Returns { session, mapped, checked, error, reportFetched, becameGranted }.
 */
async function syncAaSession(session, { force = false, minIntervalMs = 0 } = {}) {
  const out = {
    session,
    mapped: null,
    checked: false,
    error: null,
    reportFetched: false,
    becameGranted: false,
  };
  if (!session?.id || !config.digitapBankDataLiveEnabled || !session.provider_request_id) {
    return out;
  }

  const wasGranted = isGrantedLike(session);
  let s = session;
  const now = Date.now();

  if (!isGrantedLike(s)) {
    const last = lastStatusCheckAt.get(s.id) || 0;
    if (force || now - last >= minIntervalMs) {
      try {
        const statusResult = await digitapBankDataService.statusCheck(s.provider_request_id);
        out.mapped = digitapBankDataService.mapTxnStatusToConsent(statusResult.txnStatus);
        s = await applyMappedStatus(s, out.mapped, statusResult.raw || {});
        out.checked = true;
      } catch (err) {
        out.error = err;
        console.warn(`[AA Sync] statuscheck failed session=${s.id}:`, err.message);
      }
      remember(lastStatusCheckAt, s.id, Date.now());
    }
  }

  if (isGrantedLike(s) && reportBlobMissing(s)) {
    const lastReport = lastReportAttemptAt.get(s.id) || 0;
    if (force || now - lastReport >= REPORT_RETRY_MIN_INTERVAL_MS) {
      remember(lastReportAttemptAt, s.id, now);
      try {
        const res = await retrieveAndStoreReport(s);
        s = res.session;
        out.reportFetched = res.fetched;
      } catch (err) {
        console.warn(`[AA Sync] retrievereport failed session=${s.id}:`, err.message);
      }
    }
  }

  out.session = s;
  out.becameGranted = !wasGranted && isGrantedLike(s);
  return out;
}

/**
 * Sync the latest session plus any older non-final sessions from the last 48h,
 * so a customer finishing an older link is still picked up.
 */
async function syncApplicationAaSessions(applicationId, { force = false } = {}) {
  const sessions = await getRecentAaSessions(applicationId);
  if (!sessions.length) {
    return { sessions: [], latest: null, effective: null, reportFetched: false, becameGranted: false };
  }

  const now = Date.now();
  const results = await Promise.all(
    sessions.map((s, idx) => {
      if (idx === 0) {
        return syncAaSession(s, { force, minIntervalMs: LATEST_MIN_INTERVAL_MS });
      }
      const started = s.initiated_at ? new Date(s.initiated_at).getTime() : now;
      if (now - started > OLDER_SESSION_POLL_WINDOW_MS && !isGrantedLike(s)) {
        return Promise.resolve({ session: s, reportFetched: false, becameGranted: false });
      }
      return syncAaSession(s, { minIntervalMs: OLDER_MIN_INTERVAL_MS });
    })
  );

  const synced = results.map((r) => r.session);
  return {
    sessions: synced,
    latest: synced[0],
    effective: pickEffectiveSession(synced),
    reportFetched: results.some((r) => r.reportFetched),
    becameGranted: results.some((r) => r.becameGranted),
  };
}

const TERMINAL_FAILURE_STATUSES = new Set(['failed', 'denied', 'timeout']);

/**
 * After a webhook whose statuscheck still showed pending, re-check a few times in-process.
 * `onReady(session)` runs once when the session becomes granted / gets its report.
 */
function scheduleAaFollowUpChecks(sessionId, onReady) {
  let attempt = 0;
  const run = async () => {
    try {
      const current = await getAaSessionById(sessionId);
      if (!current) return;
      if (hasReport(current)) return;
      const res = await syncAaSession(current, { force: true });
      if (res.becameGranted || res.reportFetched) {
        if (typeof onReady === 'function') await onReady(res.session);
        return;
      }
      if (TERMINAL_FAILURE_STATUSES.has(lowerStatus(res.session))) return;
    } catch (err) {
      console.warn(`[AA Sync] follow-up check failed session=${sessionId}:`, err.message);
    }
    attempt += 1;
    if (attempt < FOLLOW_UP_DELAYS_MS.length) {
      const timer = setTimeout(run, FOLLOW_UP_DELAYS_MS[attempt] - FOLLOW_UP_DELAYS_MS[attempt - 1]);
      timer.unref?.();
    }
  };
  const timer = setTimeout(run, FOLLOW_UP_DELAYS_MS[0]);
  timer.unref?.();
}

module.exports = {
  syncAaSession,
  syncApplicationAaSessions,
  scheduleAaFollowUpChecks,
  attemptsFromSession,
  getLastCheckedAt,
  isGrantedLike,
  hasReport,
};
