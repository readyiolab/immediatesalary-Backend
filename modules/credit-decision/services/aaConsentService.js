const db = require('../../../config/database');
const TABLES = require('../../../config/tables');
const crypto = require('crypto');

const AA_SESSIONS_TABLE = TABLES.AA_CONSENT_SESSIONS;
const WEBHOOK_EVENTS_TABLE = TABLES.DIGITAP_WEBHOOK_EVENTS;

async function createAaSession({
  loanApplicationId,
  userId,
  consentId,
  graphThreadId,
  expiresAt,
  provider = 'digitap',
  providerRequestId = null,
  clientRefNum = null,
  hostedUrl = null,
  reportSubtype = null,
  providerStatus = null,
  providerCode = null,
}) {
  const result = await db.insert(AA_SESSIONS_TABLE, {
    loan_application_id: loanApplicationId,
    user_id: userId,
    consent_id: consentId,
    status: 'pending',
    graph_thread_id: graphThreadId,
    expires_at: expiresAt,
    provider,
    provider_request_id: providerRequestId,
    client_ref_num: clientRefNum,
    hosted_url: hostedUrl,
    report_subtype: reportSubtype,
    provider_status: providerStatus,
    provider_code: providerCode,
  });
  return result.insertId;
}

async function getLatestAaSession(loanApplicationId) {
  const row = await db.query(
    `SELECT * FROM ${AA_SESSIONS_TABLE}
     WHERE loan_application_id = ?
     ORDER BY id DESC LIMIT 1`,
    [loanApplicationId]
  );
  return row || null;
}

async function getActivePendingSession(loanApplicationId) {
  const row = await db.query(
    `SELECT * FROM ${AA_SESSIONS_TABLE}
     WHERE loan_application_id = ?
       AND status IN ('pending', 'in_progress')
       AND (expires_at IS NULL OR expires_at > NOW())
     ORDER BY id DESC LIMIT 1`,
    [loanApplicationId]
  );
  return row || null;
}

/** Mark open pending/in_progress sessions superseded so a fresh AA link can start cleanly. */
async function supersedePendingSessions(loanApplicationId) {
  if (!loanApplicationId) return 0;
  try {
    const result = await db.update(
      AA_SESSIONS_TABLE,
      { status: 'expired', provider_status: 'superseded' },
      `loan_application_id = ? AND status IN ('pending', 'in_progress')`,
      [loanApplicationId]
    );
    return Number(result?.affectedRows || 0);
  } catch (err) {
    console.warn('[AA] supersedePendingSessions failed:', err.message);
    return 0;
  }
}

async function getSessionByProviderRequestId(providerRequestId) {
  if (!providerRequestId) return null;
  return (
    (await db.query(
      `SELECT * FROM ${AA_SESSIONS_TABLE} WHERE provider_request_id = ? LIMIT 1`,
      [providerRequestId]
    )) || null
  );
}

async function getSessionByProviderTxnId(providerTxnId) {
  if (!providerTxnId) return null;
  return (
    (await db.query(
      `SELECT * FROM ${AA_SESSIONS_TABLE} WHERE provider_txn_id = ? ORDER BY id DESC LIMIT 1`,
      [String(providerTxnId)]
    )) || null
  );
}

async function getSessionByClientRefNum(clientRefNum) {
  if (!clientRefNum) return null;
  return (
    (await db.query(
      `SELECT * FROM ${AA_SESSIONS_TABLE} WHERE client_ref_num = ? ORDER BY id DESC LIMIT 1`,
      [String(clientRefNum)]
    )) || null
  );
}

async function getAaSessionById(sessionId) {
  if (!sessionId) return null;
  return (
    (await db.query(`SELECT * FROM ${AA_SESSIONS_TABLE} WHERE id = ? LIMIT 1`, [sessionId])) || null
  );
}

/**
 * List columns for status checks. raw_report_json is a multi-megabyte blob and is
 * loaded only when a caller needs to build the bank tables.
 */
const AA_SESSION_LIST_COLUMNS = `
  id, loan_application_id, user_id, provider, consent_id, provider_request_id,
  provider_txn_id, client_ref_num, hosted_url, provider_status, provider_code,
  callback_type, raw_status_json, report_subtype, webhook_received_at,
  report_fetched_at, status, initiated_at, expires_at, granted_at, graph_thread_id,
  (raw_report_json IS NOT NULL) AS has_report_json
`;

function sessionHasStoredReport(session) {
  if (!session) return false;
  if (String(session.status || '').toLowerCase() === 'report_ready') return true;
  if (session.raw_report_json) return true;
  return Number(session.has_report_json) === 1;
}

async function loadAaSessionReportJson(sessionId) {
  if (!sessionId) return null;
  const row = await db.query(
    `SELECT raw_report_json FROM ${AA_SESSIONS_TABLE} WHERE id = ? LIMIT 1`,
    [sessionId]
  );
  return row?.raw_report_json || null;
}

/**
 * Newest first. Always includes the latest session; older ones only within `days`.
 * Does not select raw_report_json.
 */
async function getRecentAaSessions(loanApplicationId, { days = 7, limit = 5 } = {}) {
  const rows = await db.queryAll(
    `SELECT ${AA_SESSION_LIST_COLUMNS}
     FROM ${AA_SESSIONS_TABLE}
     WHERE loan_application_id = ?
     ORDER BY id DESC LIMIT ?`,
    [loanApplicationId, Number(limit) || 5]
  );
  const list = Array.isArray(rows) ? rows : [];
  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
  return list.filter((row, idx) => {
    if (idx === 0) return true;
    const started = row.initiated_at ? new Date(row.initiated_at).getTime() : null;
    return started == null || started >= cutoff;
  });
}

const READY_SESSION_STATUSES = ['granted', 'report_ready'];

function sessionReadyRank(session) {
  const status = String(session?.status || '').toLowerCase();
  if (status === 'report_ready' || session?.raw_report_json || Number(session?.has_report_json) === 1) return 2;
  if (status === 'granted') return 1;
  return 0;
}

/**
 * Effective session: newest with a stored report, else newest granted, else newest overall.
 * `sessions` must be ordered newest first.
 */
function pickEffectiveSession(sessions = []) {
  const list = (Array.isArray(sessions) ? sessions : []).filter(Boolean);
  if (!list.length) return null;
  const withReport = list.find((s) => sessionReadyRank(s) === 2);
  if (withReport) return withReport;
  const granted = list.find((s) => sessionReadyRank(s) === 1);
  return granted || list[0];
}

async function getEffectiveAaSession(loanApplicationId) {
  const sessions = await getRecentAaSessions(loanApplicationId);
  return pickEffectiveSession(sessions);
}

async function updateAaSession(sessionId, patch = {}) {
  if (!sessionId || !Object.keys(patch).length) return;
  await db.update(AA_SESSIONS_TABLE, patch, 'id = ?', [sessionId]);
}

function mappedToSessionStatus(localStatus) {
  switch (localStatus) {
    case 'granted':
    case 'denied':
    case 'failed':
    case 'timeout':
      return localStatus;
    default:
      return 'in_progress';
  }
}

/**
 * Persist a Digitap statuscheck result without ever moving a session backwards:
 * granted / report_ready rows are never overwritten by a pending or failed result,
 * and report_ready is never reset to granted. Returns the session as stored.
 */
async function applyMappedStatus(session, mapped, rawStatus = null) {
  if (!session?.id || !mapped) return session;
  const current = String(session.status || '').toLowerCase();
  const next = mappedToSessionStatus(mapped.localStatus);
  const nextIsGranted = next === 'granted';

  if (current === 'report_ready' || (current === 'granted' && !nextIsGranted)) {
    if (nextIsGranted && mapped.txnId && !session.provider_txn_id) {
      await updateAaSession(session.id, { provider_txn_id: mapped.txnId });
      return { ...session, provider_txn_id: mapped.txnId };
    }
    return session;
  }

  const patch = {
    status: next,
    provider_status: mapped.providerStatus ?? session.provider_status ?? null,
    provider_code: mapped.providerCode ?? session.provider_code ?? null,
    provider_txn_id: mapped.txnId || session.provider_txn_id || null,
    granted_at: nextIsGranted ? session.granted_at || new Date() : session.granted_at || null,
  };
  if (rawStatus) patch.raw_status_json = JSON.stringify(rawStatus);

  const where = nextIsGranted
    ? `id = ? AND status <> 'report_ready'`
    : `id = ? AND status NOT IN ('granted', 'report_ready')`;
  const result = await db.update(AA_SESSIONS_TABLE, patch, where, [session.id]);
  if (!result?.affected_rows) {
    // Another writer (webhook / poll) moved the row forward first
    return (await getAaSessionById(session.id)) || session;
  }
  return { ...session, ...patch };
}

async function updateAaSessionStatus(sessionId, status) {
  const patch = { status };
  if (status === 'granted' || status === 'report_ready') {
    patch.granted_at = new Date();
  }
  await updateAaSession(sessionId, patch);
}

async function markConsentGrantedByConsentId(consentId) {
  const session = await db.query(
    `SELECT id, loan_application_id, graph_thread_id FROM ${AA_SESSIONS_TABLE}
     WHERE consent_id = ? OR provider_request_id = ?
     ORDER BY id DESC LIMIT 1`,
    [consentId, consentId]
  );
  if (!session) return null;
  await updateAaSessionStatus(session.id, 'granted');
  return session;
}

function hashPayload(body) {
  const canonical = typeof body === 'string' ? body : JSON.stringify(body || {});
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

const REPROCESSABLE_WEBHOOK_OUTCOMES = new Set(['verify_failed', 'pending', 'no_session']);

/**
 * Durable webhook idempotency. Returns { inserted, eventId, reprocess }.
 * `reprocess` is true for a duplicate whose earlier delivery never reached a final outcome.
 */
async function recordWebhookEvent({
  providerRequestId,
  providerTxnId = null,
  callbackType,
  payload,
  loanApplicationId = null,
}) {
  const payloadHash = hashPayload(payload);
  try {
    const result = await db.insert(WEBHOOK_EVENTS_TABLE, {
      provider_request_id: String(providerRequestId),
      provider_txn_id: providerTxnId ? String(providerTxnId) : '',
      callback_type: String(callbackType || 'TRANSACTION_COMPLETE'),
      payload_hash: payloadHash,
      loan_application_id: loanApplicationId,
      processed_status: 'received',
    });
    return { inserted: true, eventId: result.insertId, payloadHash, reprocess: false };
  } catch (err) {
    // Unique key collision → duplicate
    if (err.code === 'ER_DUP_ENTRY' || /duplicate/i.test(err.message || '')) {
      const existing = await db.query(
        `SELECT id, processed_status FROM ${WEBHOOK_EVENTS_TABLE}
         WHERE provider_request_id = ? AND provider_txn_id = ? AND callback_type = ? AND payload_hash = ?
         LIMIT 1`,
        [
          String(providerRequestId),
          providerTxnId ? String(providerTxnId) : '',
          String(callbackType || 'TRANSACTION_COMPLETE'),
          payloadHash,
        ]
      );
      const outcome = String(existing?.processed_status || '').toLowerCase();
      // Retries of events that never reached a final answer must be verified again
      const reprocess = Boolean(existing?.id) && REPROCESSABLE_WEBHOOK_OUTCOMES.has(outcome);
      return { inserted: false, eventId: existing?.id || null, payloadHash, reprocess };
    }
    throw err;
  }
}

async function markWebhookProcessed(eventId, status = 'processed') {
  if (!eventId) return;
  await db.update(WEBHOOK_EVENTS_TABLE, { processed_status: status }, 'id = ?', [eventId]);
}

module.exports = {
  AA_SESSIONS_TABLE,
  WEBHOOK_EVENTS_TABLE,
  createAaSession,
  getLatestAaSession,
  getActivePendingSession,
  supersedePendingSessions,
  getSessionByProviderRequestId,
  getSessionByProviderTxnId,
  getSessionByClientRefNum,
  getAaSessionById,
  getRecentAaSessions,
  pickEffectiveSession,
  getEffectiveAaSession,
  sessionHasStoredReport,
  loadAaSessionReportJson,
  READY_SESSION_STATUSES,
  updateAaSession,
  applyMappedStatus,
  updateAaSessionStatus,
  markConsentGrantedByConsentId,
  recordWebhookEvent,
  markWebhookProcessed,
  hashPayload,
};
