/**
 * Digitap Employment Verification — UAN-Advanced V3 (Guide v2.3)
 * Base: https://svc.digitap.ai/cv | UAT https://svcdemo.digitap.work/cv
 * Auth: Authorization Basic base64(client_id:client_secret)
 *
 * POST /v3/uan_advanced/sync
 *
 * Lookup (exclusive — never mix methods or Digitap returns 400):
 *   - UAN:   { client_ref_num, uan }
 *   - Mobile:{ client_ref_num, mobile }  (10-digit Indian mobile)
 * HTTP 506 / result_code 103|104 — do not retry; do not trip circuit.
 * HTTP 505 — retry once; counts as outage if still failing.
 * Never logs UAN, PAN, or names.
 */
const config = require('../../config/dotenvConfig');
const { CircuitBreaker, createRetriableAxios } = require('../../utils/infra/retry');

const RESULT_SUCCESS = 101;
const RESULT_NO_RECORD = 103;
const RESULT_TOO_MANY = 104;

const PROD_CV_BASE = 'https://svc.digitap.ai/cv';
const UAT_CV_BASE = 'https://svcdemo.digitap.work/cv';

const employmentCircuit = new CircuitBreaker({
  name: 'DigitapEmployment',
  failureThreshold: 4,
  resetTimeout: 60000,
});

const httpClient = createRetriableAxios({
  timeout: 60000,
  maxAttempts: 2,
  baseDelay: 1000,
  context: 'DigitapEmploymentHTTP',
});

function clientId() {
  return String(config.digitapEmploymentClientId || config.digitapClientId || '').trim();
}

function clientSecret() {
  return String(config.digitapEmploymentClientSecret || config.digitapClientSecret || '').trim();
}

function defaultCvBase(nodeEnv) {
  return (nodeEnv || process.env.NODE_ENV) === 'production' ? PROD_CV_BASE : UAT_CV_BASE;
}

function isApiDigitapHost(url) {
  return /api\.digitap\.ai/i.test(String(url || ''));
}

/**
 * CV suite lives on svc.digitap.ai/cv, not api.digitap.ai (DigiLocker/penny).
 */
function resolveEmploymentApiBase({ employmentBaseUrl, nodeEnv } = {}) {
  const explicit = String(
    employmentBaseUrl !== undefined ? employmentBaseUrl : config.digitapEmploymentBaseUrl || ''
  ).trim().replace(/\/$/, '');

  if (explicit) {
    if (isApiDigitapHost(explicit) && !/\/cv$/i.test(explicit)) {
      return defaultCvBase(nodeEnv);
    }
    return /\/cv$/i.test(explicit) ? explicit : `${explicit}/cv`;
  }

  return defaultCvBase(nodeEnv);
}

function apiBase() {
  return resolveEmploymentApiBase();
}

function basicAuthHeader() {
  return `Basic ${Buffer.from(`${clientId()}:${clientSecret()}`, 'utf8').toString('base64')}`;
}

function assertLiveReady() {
  if (!config.digitapEmploymentLiveEnabled) {
    const err = new Error(
      'Digitap Employment Verification is not live-enabled. Set DIGITAP_EMPLOYMENT_LIVE_ENABLED=true.'
    );
    err.code = 'DIGITAP_EMPLOYMENT_NOT_LIVE';
    throw err;
  }
  if (!clientId() || !clientSecret()) {
    const err = new Error(
      'Digitap Employment credentials missing (DIGITAP_EMPLOYMENT_CLIENT_ID/SECRET or DIGITAP_CLIENT_ID/SECRET).'
    );
    err.code = 'DIGITAP_EMPLOYMENT_CONFIG';
    throw err;
  }
}

function truncateRef(ref) {
  return String(ref || `uan-${Date.now()}`)
    .replace(/[^a-zA-Z0-9_-]/g, '-')
    .slice(0, 45);
}

function isActiveEmployment(emp) {
  if (!emp) return false;
  const exit = emp.date_of_exit;
  return (
    !exit ||
    exit === '' ||
    exit === '1800-01-01' ||
    String(exit).startsWith('1800')
  );
}

function detectMoonlighting(employmentHistory) {
  if (!Array.isArray(employmentHistory) || employmentHistory.length === 0) return 0;
  const active = employmentHistory.filter(isActiveEmployment);
  return active.length > 1 ? 1 : 0;
}

function mapEmploymentRow(uan, name, h, extra = {}) {
  return {
    uan,
    name,
    establishment_name: h.establishment_name || null,
    establishment_id: h.establishment_id || null,
    member_id: h.member_id || null,
    date_of_joining: h.date_of_joining || null,
    date_of_exit: h.date_of_exit || '',
    leave_reason: h.leave_reason || '',
    employment_period_in_months: h.employment_period_in_months ?? null,
    employer_confidence_score: h.employer_confidence_score ?? null,
    epfo: h.epfo || extra.epfo || null,
  };
}

/** Digitap sometimes sends Basic_details / Date_of_birth (Pascal) instead of snake_case. */
function normalizeBasicDetails(rec) {
  if (!rec || typeof rec !== 'object') return null;
  const raw = rec.basic_details || rec.Basic_details;
  if (!raw || typeof raw !== 'object') return null;
  return {
    name: raw.name || null,
    gender: raw.gender || null,
    date_of_birth: raw.date_of_birth || raw.Date_of_birth || null,
    mobile: raw.mobile || null,
    aadhaar_verification_status:
      raw.aadhaar_verification_status !== undefined ? raw.aadhaar_verification_status : null,
    employee_confidence_score:
      raw.employee_confidence_score !== undefined ? raw.employee_confidence_score : null,
  };
}

/** Last 10 digits of an Indian mobile (strips +91 / non-digits). */
function normalizeMobile10(mobile) {
  const digits = String(mobile || '').replace(/\D/g, '');
  if (digits.length < 10) return '';
  return digits.slice(-10);
}

function extractBasicDetailsByUan(result = {}) {
  const details = result.uan_details && typeof result.uan_details === 'object' ? result.uan_details : {};
  const map = {};
  for (const [uan, rec] of Object.entries(details)) {
    const basic = normalizeBasicDetails(rec);
    if (basic) map[uan] = basic;
  }
  return map;
}

function extractUanList(result = {}) {
  if (Array.isArray(result.uan)) return result.uan.filter(Boolean).map(String);
  if (result.uan) return [String(result.uan)];
  return [];
}

/**
 * Structured employment extras from a Digitap result (or full API payload).
 * Used by verify response and when rehydrating from verification_response.
 */
function extractEmploymentExtras(resultOrPayload = {}) {
  const payload =
    resultOrPayload && typeof resultOrPayload === 'object' ? resultOrPayload : {};
  const result =
    payload.result && typeof payload.result === 'object' ? payload.result : payload;
  const summary = result.summary && typeof result.summary === 'object' ? result.summary : null;
  const uan_list = extractUanList(result);
  const basic_details_by_uan = extractBasicDetailsByUan(result);
  const name_dob_filtering_score =
    result.name_dob_filtering_score !== undefined
      ? result.name_dob_filtering_score
      : payload.name_dob_filtering_score !== undefined
        ? payload.name_dob_filtering_score
        : null;
  const input_data =
    (result.input_data && typeof result.input_data === 'object' ? result.input_data : null) ||
    (payload.input_data && typeof payload.input_data === 'object' ? payload.input_data : null);

  return {
    summary,
    uan_list,
    basic_details_by_uan,
    epfo_details: result.epfo_details || payload.epfo_details || null,
    name_dob_filtering_score,
    input_data,
  };
}

/**
 * Build full admin employment object from a tbl_uan_verifications row
 * (parses verification_response so existing records show full Digitap details).
 */
function buildEmploymentFromVerificationRow(row = {}) {
  let history = row.employment_history || null;
  if (typeof history === 'string') {
    try {
      history = JSON.parse(history);
    } catch {
      history = [];
    }
  }
  if (!Array.isArray(history)) history = [];

  let raw = row.verification_response || null;
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      raw = null;
    }
  }

  const extras = raw ? extractEmploymentExtras(raw) : {
    summary: null,
    uan_list: [],
    basic_details_by_uan: {},
    epfo_details: null,
    name_dob_filtering_score: null,
    input_data: null,
  };

  // If history was stored without names (Basic_details casing bug), backfill from extras
  if (history.length > 0 && Object.keys(extras.basic_details_by_uan || {}).length > 0) {
    history = history.map((h) => {
      if (!h || typeof h !== 'object') return h;
      if (h.name) return h;
      const basic = extras.basic_details_by_uan[h.uan];
      return basic?.name ? { ...h, name: basic.name } : h;
    });
  }

  // Rebuild history from raw if stored history is empty but raw has data
  if (history.length === 0 && raw) {
    const result = raw.result && typeof raw.result === 'object' ? raw.result : raw;
    history = flattenEmploymentHistory(result);
  }

  return {
    uan: row.uan || null,
    uan_status: row.uan_status || row.status || null,
    moonlighting_detected: row.moonlighting_detected ?? null,
    employment_history: history,
    summary: extras.summary,
    uan_list: extras.uan_list.length ? extras.uan_list : (row.uan ? [row.uan] : []),
    basic_details_by_uan: extras.basic_details_by_uan,
    epfo_details: extras.epfo_details,
    name_dob_filtering_score: extras.name_dob_filtering_score,
    input_data: extras.input_data,
    verified_at: row.uan_verified_at || row.created_at || null,
  };
}

function flattenEmploymentHistory(result = {}) {
  const details = result.uan_details && typeof result.uan_details === 'object' ? result.uan_details : {};
  const recent = result.summary?.recent_employer_data && typeof result.summary.recent_employer_data === 'object'
    ? result.summary.recent_employer_data
    : null;
  const rows = [];
  for (const [uan, rec] of Object.entries(details)) {
    if (!rec || typeof rec !== 'object') continue;
    const basic = normalizeBasicDetails(rec);
    const name = basic?.name || null;
    const history = Array.isArray(rec.employment_history) ? rec.employment_history : [];
    const current = rec.employment_details && typeof rec.employment_details === 'object' ? rec.employment_details : null;
    const source = history.length > 0 ? history : current ? [current] : [];
    for (const h of source) {
      if (!h || typeof h !== 'object') continue;
      const epfo =
        h.epfo ||
        (recent && (recent.matching_uan === uan || recent.establishment_id === h.establishment_id)
          ? recent.epfo
          : null);
      rows.push(mapEmploymentRow(uan, name, h, { epfo }));
    }
  }
  if (rows.length === 0 && recent) {
    const uan = recent.matching_uan || result.uan?.[0] || null;
    rows.push(mapEmploymentRow(uan, null, recent, { epfo: recent.epfo }));
  }
  return rows;
}

/**
 * Exclusive Digitap lookup body — never mix UAN + mobile (or PAN/name/DOB).
 * Prefer UAN when both are somehow passed.
 */
function buildUanAdvancedV3Body({ uan, mobile, clientRefNum } = {}) {
  const body = { client_ref_num: truncateRef(clientRefNum) };
  const normalizedUan = String(uan || '').replace(/\D/g, '');
  if (/^\d{12}$/.test(normalizedUan)) {
    body.uan = normalizedUan;
    return body;
  }
  const normalizedMobile = normalizeMobile10(mobile);
  if (/^\d{10}$/.test(normalizedMobile)) {
    body.mobile = normalizedMobile;
  }
  return body;
}

const FRIENDLY_NO_RECORD =
  'No employment records found for this UAN or mobile. Confirm the number with the customer and try again.';

function resultCodeMessage(resultCode, vendorMessage) {
  if (Number(resultCode) === RESULT_NO_RECORD) return FRIENDLY_NO_RECORD;
  if (Number(resultCode) === RESULT_TOO_MANY) {
    return vendorMessage ? String(vendorMessage) : 'Too many responses';
  }
  if (vendorMessage) return String(vendorMessage);
  return 'Employment verification failed';
}

function isEmploymentCircuitFailure(httpStatus, { network = false } = {}) {
  if (network) return true;
  const s = Number(httpStatus);
  return s === 500 || s === 502 || s === 503 || s === 504 || s === 505;
}

function requestBodyKeys(body) {
  return body && typeof body === 'object' ? Object.keys(body).sort() : [];
}

function logSafeEmploymentOutcome({ httpStatus, resultCode, requestId, message, code, requestKeys }) {
  console.warn(
    '[DigitapEmployment]',
    JSON.stringify({
      http_response_code: httpStatus ?? null,
      result_code: resultCode ?? null,
      request_id: requestId || null,
      message: message || null,
      code: code || null,
      request_keys: Array.isArray(requestKeys) ? requestKeys : undefined,
    })
  );
}

function employmentError({ message, code, status, resultCode, requestId, digitap }) {
  const err = new Error(message);
  err.code = code;
  err.status = status;
  err.result_code = resultCode ?? null;
  err.requestId = requestId || null;
  err.digitap = digitap || null;
  return err;
}

function throwIfCircuitOpen() {
  if (employmentCircuit.canRequest()) return;
  console.warn('[CircuitBreaker:DigitapEmployment] Circuit is OPEN, rejecting request');
  throw employmentError({
    message: 'Employment verification is temporarily unavailable. Try again shortly.',
    code: 'DIGITAP_EMPLOYMENT_CIRCUIT_OPEN',
    status: 503,
  });
}

function recordCircuitOutcome(httpStatus, { network = false } = {}) {
  if (isEmploymentCircuitFailure(httpStatus, { network })) {
    employmentCircuit.recordFailure();
  } else {
    employmentCircuit.recordSuccess();
  }
}

async function postUanAdvancedV3Sync(body) {
  const url = `${apiBase()}/v3/uan_advanced/sync`;
  const headers = {
    Authorization: basicAuthHeader(),
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  return httpClient.post(url, body, {
    headers,
    validateStatus: (s) => s >= 200 && s < 600,
  });
}

function payloadHttpStatus(response, fallback) {
  const payload = response?.data && typeof response.data === 'object' ? response.data : {};
  return Number(payload.http_response_code || response?.status || fallback || 0);
}

async function verifyUanAdvancedV3({ uan, mobile, clientRefNum } = {}) {
  assertLiveReady();

  const normalizedUan = String(uan || '').replace(/\D/g, '');
  const normalizedMobile = normalizeMobile10(mobile);
  const hasUan = /^\d{12}$/.test(normalizedUan);
  const hasMobile = /^\d{10}$/.test(normalizedMobile);

  if (!hasUan && !hasMobile) {
    throw employmentError({
      message: 'Provide a 12-digit UAN or a 10-digit mobile number',
      code: 'DIGITAP_EMPLOYMENT_INPUT',
      status: 400,
    });
  }

  const body = buildUanAdvancedV3Body({
    uan: hasUan ? normalizedUan : undefined,
    mobile: hasUan ? undefined : normalizedMobile,
    clientRefNum,
  });
  if (!body.uan && !body.mobile) {
    throw employmentError({
      message: 'Provide a 12-digit UAN or a 10-digit mobile number',
      code: 'DIGITAP_EMPLOYMENT_INPUT',
      status: 400,
    });
  }
  const requestKeys = requestBodyKeys(body);

  throwIfCircuitOpen();

  let response;
  try {
    response = await postUanAdvancedV3Sync(body);
    if (payloadHttpStatus(response) === 505) {
      response = await postUanAdvancedV3Sync(body);
    }
  } catch (error) {
    const payload = error.response?.data && typeof error.response.data === 'object' ? error.response.data : {};
    const httpStatus = error.response?.status;
    const requestId = payload.request_id || null;
    const message = payload.message || error.message || 'Digitap Employment API failed';
    logSafeEmploymentOutcome({
      httpStatus,
      resultCode: payload.result_code,
      requestId,
      message,
      code: 'DIGITAP_EMPLOYMENT_HTTP',
      requestKeys,
    });

    const is506 = httpStatus === 506 || Number(payload.http_response_code) === 506;
    recordCircuitOutcome(is506 ? 506 : httpStatus, { network: !error.response });

    if (is506) {
      throw employmentError({
        message: payload.message || 'No result found in source.',
        code: 'DIGITAP_EMPLOYMENT_NO_SOURCE',
        status: 400,
        requestId,
        digitap: payload,
      });
    }

    throw employmentError({
      message,
      code: 'DIGITAP_EMPLOYMENT_HTTP',
      status: isEmploymentCircuitFailure(httpStatus, { network: !error.response }) ? 503 : 400,
      resultCode: payload.result_code,
      requestId,
      digitap: payload,
    });
  }

  const payload = response.data || {};
  const httpStatus = payloadHttpStatus(response);
  const requestId = payload.request_id || null;

  if (httpStatus === 506) {
    logSafeEmploymentOutcome({
      httpStatus,
      resultCode: payload.result_code,
      requestId,
      message: payload.message,
      code: 'DIGITAP_EMPLOYMENT_NO_SOURCE',
    });
    recordCircuitOutcome(506);
    throw employmentError({
      message: payload.message || 'No result found in source.',
      code: 'DIGITAP_EMPLOYMENT_NO_SOURCE',
      status: 400,
      requestId,
      digitap: payload,
    });
  }

  if (httpStatus === 505) {
    logSafeEmploymentOutcome({
      httpStatus,
      resultCode: payload.result_code,
      requestId,
      message: payload.message,
      code: 'DIGITAP_EMPLOYMENT_SOURCE_BUSY',
    });
    recordCircuitOutcome(505);
    throw employmentError({
      message: payload.message || 'Source is busy or unavailable. Try again later',
      code: 'DIGITAP_EMPLOYMENT_SOURCE_BUSY',
      status: 503,
      requestId,
      digitap: payload,
    });
  }

  if (httpStatus >= 400) {
    logSafeEmploymentOutcome({
      httpStatus,
      resultCode: payload.result_code,
      requestId,
      message: payload.message,
      code: 'DIGITAP_EMPLOYMENT_HTTP',
      requestKeys,
    });
    recordCircuitOutcome(httpStatus);
    throw employmentError({
      message: payload.message || `Digitap Employment HTTP ${httpStatus}`,
      code: 'DIGITAP_EMPLOYMENT_HTTP',
      status: isEmploymentCircuitFailure(httpStatus) ? 503 : 400,
      resultCode: payload.result_code,
      requestId,
      digitap: payload,
    });
  }

  recordCircuitOutcome(httpStatus);

  const resultCode = Number(payload.result_code);
  if (resultCode !== RESULT_SUCCESS) {
    logSafeEmploymentOutcome({
      httpStatus,
      resultCode,
      requestId,
      message: payload.message,
      code: 'DIGITAP_EMPLOYMENT_RESULT',
    });
    throw employmentError({
      message: resultCodeMessage(resultCode, payload.message),
      code: 'DIGITAP_EMPLOYMENT_RESULT',
      status: 400,
      resultCode,
      requestId,
      digitap: payload,
    });
  }

  const result = payload.result || {};
  const employmentHistory = flattenEmploymentHistory(result);
  const extras = extractEmploymentExtras(payload);
  const matchingUan =
    result.summary?.recent_employer_data?.matching_uan ||
    result.summary?.matching_uan ||
    (Array.isArray(result.uan) ? result.uan[0] : result.uan) ||
    (hasUan ? normalizedUan : null);

  return {
    success: true,
    result_code: RESULT_SUCCESS,
    request_id: requestId,
    client_ref_num: payload.client_ref_num || body.client_ref_num,
    uan: matchingUan,
    employment_history: employmentHistory,
    moonlighting_detected: detectMoonlighting(employmentHistory),
    summary: extras.summary,
    uan_list: extras.uan_list.length ? extras.uan_list : [matchingUan],
    basic_details_by_uan: extras.basic_details_by_uan,
    epfo_details: extras.epfo_details,
    name_dob_filtering_score: extras.name_dob_filtering_score,
    input_data: extras.input_data,
    raw: payload,
  };
}

/** @deprecated Use verifyUanAdvancedV3 — kept so older callers keep working. */
const verifyUanBasicV5 = verifyUanAdvancedV3;

module.exports = {
  verifyUanAdvancedV3,
  verifyUanBasicV5,
  flattenEmploymentHistory,
  detectMoonlighting,
  isActiveEmployment,
  resultCodeMessage,
  FRIENDLY_NO_RECORD,
  isEmploymentCircuitFailure,
  resolveEmploymentApiBase,
  throwIfCircuitOpen,
  employmentCircuit,
  assertLiveReady,
  apiBase,
  clientId,
  buildUanAdvancedV3Body,
  normalizeMobile10,
  normalizeBasicDetails,
  extractBasicDetailsByUan,
  extractEmploymentExtras,
  buildEmploymentFromVerificationRow,
  RESULT_SUCCESS,
  RESULT_NO_RECORD,
  RESULT_TOO_MANY,
};
