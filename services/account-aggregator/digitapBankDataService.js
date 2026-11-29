/**
 * Digitap Bank Data UI — generateurl / statuscheck / retrievereport.
 * Auth: RSA signature (default) or Authorization Basic (header mode).
 * Delete uses separate digitap.ai host + Basic Auth (AA PDF §8).
 */
const config = require('../../config/dotenvConfig');
const digitapClient = require('../digitap/digitapClient');
const { resolveProductionSafeAaVendor, resolveBankAuthMode, resolveBankAuthUsername } = require('../digitap/digitapAaMode');

const ONETIME_MAX_MONTHS = 13;

function monthStamp(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

/** YYYY-MM-DD for today — Digitap AA rejects future fi_date_range.end_date. */
function todayStamp(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function monthsAgo(n) {
  const d = new Date();
  d.setMonth(d.getMonth() - n);
  return monthStamp(d);
}

function monthDiff(startMonth, endMonth) {
  const [sy, sm] = String(startMonth).split('-').map(Number);
  const [ey, em] = String(endMonth).split('-').map(Number);
  return (ey - sy) * 12 + (em - sm);
}

/** Cap ONETIME fi_date_range to Digitap max (13 months); never past the current month. */
function capFiDateRangeMonths(startMonth, endMonth, maxMonths = ONETIME_MAX_MONTHS) {
  const currentMonth = monthStamp();
  const start = String(startMonth || monthsAgo(6));
  let end = String(endMonth || currentMonth);
  if (end > currentMonth) {
    end = currentMonth;
  }
  if (monthDiff(start, end) > maxMonths) {
    const [sy, sm] = start.split('-').map(Number);
    const capped = new Date(Date.UTC(sy, sm - 1 + maxMonths, 1));
    end = monthStamp(capped);
    if (end > currentMonth) {
      end = currentMonth;
    }
  }
  return { start, end };
}

/**
 * Convert YYYY-MM → calendar days for consent fi_date_range.
 * end_date is min(last day of end month, today) — Digitap AA UI fails on future dates.
 */
function monthToRangeDates(startMonth, endMonth) {
  const { start, end } = capFiDateRangeMonths(startMonth, endMonth);
  const [ey, em] = end.split('-').map(Number);
  const lastDay = new Date(Date.UTC(ey, em, 0)).getUTCDate();
  let endDate = `${end}-${String(lastDay).padStart(2, '0')}`;
  const today = todayStamp();
  if (endDate > today) {
    endDate = today;
  }
  return {
    start_date: `${start}-01`,
    end_date: endDate,
  };
}

function resolveConsentTemplateId() {
  return String(process.env.DIGITAP_AA_CONSENT_TEMPLATE_ID || config.digitapAaConsentTemplateId || '').trim();
}

function shouldIncludeConsentPurpose() {
  return process.env.DIGITAP_BANK_CONSENT_INCLUDE_PURPOSE === 'true';
}

function applyConsentPurposeBlock(consentEntry, { includeLegacyFields = false } = {}) {
  consentEntry.purpose = {
    code: '103',
    text: 'To process borrower loan application',
  };
  if (!includeLegacyFields) {
    return;
  }
  const consentExpiry = new Date();
  consentExpiry.setDate(consentExpiry.getDate() + 1);
  consentEntry.consent = {
    expiry: consentExpiry.toISOString().slice(0, 10),
    mode: 'STORE',
    types: ['TRANSACTIONS', 'PROFILE', 'SUMMARY'],
  };
  consentEntry.data_life = { unit: 'MONTH', value: 1 };
  consentEntry.frequency = { unit: 'DAY', value: 1 };
}

function withBankClientIdentity(fields) {
  const mode = resolveBankAuthMode();
  if (mode === 'header') {
    return fields;
  }
  const clientName = resolveBankAuthUsername() || config.digitapBankClientName;
  if (!clientName) {
    return fields;
  }
  return {
    client_name: String(clientName),
    ...fields,
  };
}

function buildConsentEntry(fiDateRange) {
  const consentEntry = {
    fetch_type: 'ONETIME',
    fi_types: ['DEPOSIT'],
    fi_date_range: fiDateRange,
  };

  const templateId = resolveConsentTemplateId();
  if (templateId) {
    consentEntry.template_id = templateId;
  }

  if (shouldIncludeConsentPurpose()) {
    applyConsentPurposeBlock(consentEntry, { includeLegacyFields: !templateId });
  }

  return consentEntry;
}

function summarizeGeneratePayload(payload) {
  const cr = payload?.consent_request?.[0] || {};
  return {
    keys: Object.keys(payload || {}),
    client_name: payload?.client_name ? '(set)' : '(missing)',
    multi_aa: payload?.multi_aa || '(omitted)',
    institution_id: payload?.institution_id ? '(set)' : '(omitted)',
    consent_template_id: cr.template_id || '(missing)',
    consent_fetch_type: cr.fetch_type,
    consent_fi_types: cr.fi_types,
    consent_has_purpose: Boolean(cr.purpose),
    consent_purpose_code: cr.purpose?.code || '(missing)',
    consent_date_range: cr.fi_date_range,
  };
}

function extractGenerateUrlTraceIds(data, payload) {
  const model = data?.model || data?.result || {};
  return {
    txnId:
      data?.txn_id ||
      data?.txnId ||
      model.txn_id ||
      model.txnId ||
      null,
    requestId:
      data?.request_id ||
      data?.requestId ||
      model.request_id ||
      model.requestId ||
      null,
    clientRefNum: payload?.client_ref_num || data?.client_ref_num || null,
  };
}

function attachGenerateUrlTrace(err, data, payload) {
  const trace = extractGenerateUrlTraceIds(data, payload);
  err.txnId = trace.txnId;
  err.requestId = trace.requestId;
  err.clientRefNum = trace.clientRefNum;
  return err;
}

function logGenerateUrlTrace(data, payload) {
  const trace = extractGenerateUrlTraceIds(data, payload);
  console.error(
    '[DigitapBank] generateurl trace',
    `client_ref_num=${trace.clientRefNum || '(unknown)'}`,
    `txn_id=${trace.txnId || '(none)'}`,
    `request_id=${trace.requestId || '(none)'}`
  );
  return trace;
}

/**
 * AA generateurl payload — Digitap generateurl cURL:
 * client_ref_num, txn_completed_cburl, destination, return_url, mobile_num,
 * optional institution_id, consent_request[fetch_type, fi_types, fi_date_range].
 */
function buildGeneratePayload({
  clientRefNum,
  mobile,
  callbackUrl,
  returnUrl,
  startMonth,
  endMonth,
  aaVendor,
  includeMultiAa,
}) {
  const { start, end } = capFiDateRangeMonths(startMonth, endMonth);
  const fiDateRange = monthToRangeDates(start, end);

  const payload = {
    client_ref_num: String(clientRefNum).slice(0, 50),
    txn_completed_cburl: callbackUrl || config.digitapCallbackUrl,
    destination: 'accountaggregator',
    return_url: returnUrl || config.digitapReturnUrl,
    mobile_num: String(mobile).replace(/\D/g, '').slice(-10),
  };

  const vendor = resolveProductionSafeAaVendor(aaVendor || config.digitapAaVendor);
  if (vendor) {
    payload.aa_vendor = String(vendor);
  }
  const useMultiAa =
    includeMultiAa === true ||
    (includeMultiAa !== false &&
      (process.env.DIGITAP_MULTI_AA === 'true' || config.digitapMultiAa));
  if (useMultiAa) {
    payload.multi_aa = '1';
  }

  const institutionId = String(config.digitapAaInstitutionId || '').trim();
  if (institutionId) {
    payload.institution_id = institutionId;
  }

  payload.consent_request = [buildConsentEntry(fiDateRange)];

  return withBankClientIdentity(payload);
}

async function generateUrl(opts) {
  const payload = buildGeneratePayload(opts);
  let { httpStatus, data } = await digitapClient.postBank('/bank-data/generateurl', payload);
  let activePayload = payload;

  const vendorMsgFirst = data?.msg || data?.message || data?.error || null;
  const is020 =
    httpStatus >= 400 &&
    (String(data?.code || '').includes('020') || /error code:\s*020/i.test(String(vendorMsgFirst || '')));

  // Some Digitap clients reject multi_aa — retry once without it on Error 020.
  if (is020 && payload.multi_aa) {
    console.warn('[DigitapBank] Error 020 with multi_aa=1 — retrying generateurl without multi_aa');
    const retryPayload = buildGeneratePayload({ ...opts, includeMultiAa: false });
    ({ httpStatus, data } = await digitapClient.postBank('/bank-data/generateurl', retryPayload));
    activePayload = retryPayload;
    if (httpStatus < 400 && String(data?.status || '').toLowerCase() !== 'error') {
      return finishGenerateUrlResponse(retryPayload, httpStatus, data);
    }
  }

  if (httpStatus >= 400) {
    const vendorMsg = data?.msg || data?.message || data?.error || null;
    const err = new Error(
      vendorMsg
        ? `Digitap generateurl HTTP ${httpStatus}: ${vendorMsg}`
        : `Digitap generateurl HTTP ${httpStatus}`
    );
    err.code = data?.code || 'DIGITAP_BANK_GENERATE';
    err.httpStatus = httpStatus;
    err.vendorMessage = vendorMsg;
    attachGenerateUrlTrace(err, data, activePayload);
    console.error(
      '[DigitapBank] generateurl failed',
      `http=${httpStatus}`,
      vendorMsg ? `msg=${vendorMsg}` : '',
      data?.code ? `code=${data.code}` : '',
      `authMode=${resolveBankAuthMode()}`,
      `payload=${JSON.stringify(summarizeGeneratePayload(activePayload))}`
    );
    logGenerateUrlTrace(data, activePayload);
    if (String(data?.code || '').includes('020') || /error code:\s*020/i.test(String(vendorMsg || ''))) {
      console.error(
        '[DigitapBank] Error 020: share client_ref_num and txn_id (if present) with Digitap support (Ticket #14557).'
      );
    }
    throw err;
  }
  return finishGenerateUrlResponse(payload, httpStatus, data);
}

function finishGenerateUrlResponse(payload, httpStatus, data) {
  if (String(data?.status || '').toLowerCase() === 'error') {
    const err = new Error(data.msg || data.message || 'Digitap generateurl rejected the request');
    err.code = data.code || 'DIGITAP_BANK_GENERATE';
    err.httpStatus = httpStatus;
    throw err;
  }
  const model = data?.model || data?.result || data || {};
  const requestId = model.request_id || model.requestId || data?.request_id || null;
  const hostedUrl =
    model.url || model.URL || model.hosted_url || model.redirect_url || data?.url || null;
  if (!requestId || !hostedUrl) {
    const err = new Error('Digitap generateurl did not return request_id/url');
    err.code = 'DIGITAP_BANK_GENERATE';
    err.httpStatus = httpStatus;
    throw err;
  }
  return {
    success: true,
    requestId: String(requestId),
    hostedUrl: String(hostedUrl),
    clientRefNum: payload.client_ref_num,
    raw: data,
    httpStatus,
  };
}

async function statusCheck(requestId) {
  const payload = withBankClientIdentity({
    request_id: String(requestId),
  });
  const { httpStatus, data } = await digitapClient.postBank('/bank-data/statuscheck', payload);
  const txnStatus = data?.txn_status || data?.model?.txn_status || [];
  return {
    success: String(data?.status || '').toLowerCase() === 'success' || Array.isArray(txnStatus),
    requestId: data?.request_id || requestId,
    txnStatus: Array.isArray(txnStatus) ? txnStatus : [],
    raw: data,
    httpStatus,
  };
}

function normalizeToken(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[\s_-]/g, '');
}

const TXN_TIME_FIELDS = [
  'updated_at',
  'updatedAt',
  'created_at',
  'createdAt',
  'timestamp',
  'txn_date',
  'txnDate',
  'date',
  'time',
];

function txnTimeMs(txn) {
  for (const key of TXN_TIME_FIELDS) {
    const value = txn?.[key];
    if (value == null || value === '') continue;
    const ms = typeof value === 'number' ? value : Date.parse(value);
    if (Number.isFinite(ms)) return ms;
  }
  return null;
}

/** Oldest → newest. Uses timestamps when every attempt has one, otherwise Digitap's array order. */
function orderTxnAttempts(list) {
  const indexed = list.map((txn, index) => ({ txn, index, at: txnTimeMs(txn) }));
  if (indexed.length > 1 && indexed.every((row) => row.at != null)) {
    indexed.sort((a, b) => a.at - b.at || a.index - b.index);
  }
  return indexed;
}

function isReportGeneratedSuccess(txn) {
  return (
    normalizeToken(txn?.status) === 'success' && normalizeToken(txn?.code) === 'reportgenerated'
  );
}

/**
 * Reason for a failed attempt: cancelled | rejected | expired | failed.
 */
function classifyAaFailureReason(code, message = '', aaStatus = null) {
  const text = `${normalizeToken(code)} ${normalizeToken(message)}`;
  const finalUser = normalizeToken(aaStatus?.final_user_status);
  if (/cancel/.test(text)) return 'cancelled';
  if (finalUser === 'consentrejected' || /reject|denied|declin/.test(text)) return 'rejected';
  if (/expir|timeout|timedout/.test(text)) return 'expired';
  return 'failed';
}

const FAILURE_STATUSES = new Set(['failure', 'failed', 'error', 'rejected', 'cancelled']);

function summarizeAttempt({ txn, at }) {
  return {
    txnId: txn.txn_id || txn.txnId || null,
    code: txn.code || null,
    status: txn.status || null,
    message: txn.msg || txn.message || null,
    at: at != null ? new Date(at).toISOString() : null,
  };
}

/**
 * Map Digitap txn_status array (one entry per customer attempt) → local consent contract.
 *
 * localStatus: granted | pending | failed | denied | timeout
 * reason:      report_generated | processing | in_progress | not_started | cancelled | rejected | expired | failed
 */
function mapTxnStatusToConsent(txnStatus = []) {
  const list = Array.isArray(txnStatus) ? txnStatus.filter((t) => t && typeof t === 'object') : [];
  const ordered = orderTxnAttempts(list);
  const attempts = ordered.map(summarizeAttempt);

  const successRow = [...ordered].reverse().find((row) => isReportGeneratedSuccess(row.txn));
  if (successRow) {
    const t = successRow.txn;
    return {
      localStatus: 'granted',
      reason: 'report_generated',
      providerStatus: t.status,
      providerCode: t.code,
      providerMessage: t.msg || t.message || null,
      txnId: t.txn_id || t.txnId || null,
      terminal: true,
      attempts,
    };
  }

  const newestRow = ordered[ordered.length - 1];
  if (!newestRow) {
    return {
      localStatus: 'pending',
      reason: 'not_started',
      providerStatus: null,
      providerCode: null,
      providerMessage: null,
      txnId: null,
      terminal: false,
      attempts,
    };
  }

  const newest = newestRow.txn;
  const base = {
    providerStatus: newest.status || null,
    providerCode: newest.code || null,
    providerMessage: newest.msg || newest.message || null,
    txnId: newest.txn_id || newest.txnId || null,
    attempts,
  };
  const status = normalizeToken(newest.status);
  const finalUser = normalizeToken(newest.aa_status?.final_user_status);

  if (FAILURE_STATUSES.has(status) || finalUser === 'consentrejected') {
    const reason = classifyAaFailureReason(newest.code, base.providerMessage, newest.aa_status);
    const localStatus =
      reason === 'rejected' ? 'denied' : reason === 'expired' ? 'timeout' : 'failed';
    return { ...base, localStatus, reason, terminal: true };
  }

  if (status === 'success') {
    // Consent approved on the newest attempt, report not generated yet
    return { ...base, localStatus: 'pending', reason: 'processing', terminal: false };
  }

  return { ...base, localStatus: 'pending', reason: 'in_progress', terminal: false };
}

/**
 * Plain-language reason for a stored AA session row (used when no live statuscheck ran).
 */
function deriveAaSessionReason(session = {}) {
  const status = String(session.status || '').toLowerCase();
  if (status === 'report_ready' || session.raw_report_json || Number(session.has_report_json) === 1) {
    return 'report_ready';
  }
  if (status === 'granted') return 'processing';
  if (status === 'denied') return 'rejected';
  if (status === 'timeout') return 'expired';
  if (status === 'failed') {
    return classifyAaFailureReason(session.provider_code, session.provider_message);
  }
  const providerStatus = normalizeToken(session.provider_status);
  if (FAILURE_STATUSES.has(providerStatus)) {
    return classifyAaFailureReason(session.provider_code);
  }
  if (providerStatus === 'success') return 'processing';
  if (!session.provider_status && !session.provider_code) return 'not_started';
  return 'in_progress';
}

async function retrieveReport(txnId, { reportType = 'json', reportSubtype } = {}) {
  const payload = withBankClientIdentity({
    txn_id: String(txnId),
    report_type: reportType,
    report_subtype: reportSubtype || config.digitapBankReportSubtype || 'type1',
  });
  const { httpStatus, data } = await digitapClient.postBank('/bank-data/retrievereport', payload);
  return {
    success: true,
    report: data?.model || data?.result || data,
    raw: data,
    httpStatus,
  };
}

async function listInstitutions() {
  const payload = withBankClientIdentity({
    type: 'accountaggregator',
    fi_types: 'DEPOSIT',
  });
  const { httpStatus, data } = await digitapClient.postBank('/bank-data/institutions', payload);
  return { success: true, data, httpStatus };
}

/**
 * Delete txn data — AA PDF §8:
 * POST {svcdemo|svc}.digitap.ai/bank-data/delete
 * Body: { txn_id: string[] } (max 10)
 * Auth: HTTP Basic only (RSA signature not supported on delete)
 */
async function deleteData(txnIds = []) {
  const list = (Array.isArray(txnIds) ? txnIds : [txnIds]).map(String).filter(Boolean);
  if (!list.length) {
    const err = new Error('Digitap delete requires at least one txn_id');
    err.code = 'DIGITAP_BANK_DELETE_EMPTY';
    throw err;
  }
  if (list.length > 10) {
    const err = new Error('Digitap delete accepts at most 10 txn_id values');
    err.code = 'DIGITAP_BANK_DELETE_LIMIT';
    throw err;
  }
  const { httpStatus, data } = await digitapClient.postBankDelete({ txn_id: list });
  return { success: true, data, httpStatus };
}

module.exports = {
  generateUrl,
  statusCheck,
  retrieveReport,
  listInstitutions,
  deleteData,
  mapTxnStatusToConsent,
  deriveAaSessionReason,
  classifyAaFailureReason,
  buildGeneratePayload,
  buildConsentEntry,
  summarizeGeneratePayload,
  extractGenerateUrlTraceIds,
  resolveConsentTemplateId,
  capFiDateRangeMonths,
  monthToRangeDates,
  monthsAgo,
  monthStamp,
  todayStamp,
  ONETIME_MAX_MONTHS,
};
