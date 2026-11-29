/**
 * Vio external API client — CIBIL report checks.
 * Auth: X-API-Key. Never logs PAN / mobile / full identity payloads.
 */
const config = require('../../config/dotenvConfig');
const { createRetriableAxios } = require('../../utils/infra/retry');

const DEFAULT_BASE = 'https://vio-api.viotalinformatics.com/api/external/v1';
const DEFAULT_POLL_INTERVAL_MS = 2000;
const DEFAULT_POLL_TIMEOUT_MS = 120000;

const httpClient = createRetriableAxios({
  timeout: 45000,
  maxAttempts: 3,
  baseDelay: 1000,
  context: 'VioHTTP',
});

function baseUrl() {
  return String(config.vioApiBaseUrl || DEFAULT_BASE).replace(/\/+$/, '');
}

function assertConfigured() {
  if (!config.vioApiKey) {
    const err = new Error('Vio API key missing. Set VIO_API_KEY.');
    err.code = 'VIO_CONFIG';
    throw err;
  }
}

function authHeaders() {
  return {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'X-API-Key': config.vioApiKey,
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Build the required-only CIBIL payload (no optional address/email fields).
 */
function buildCibilPayload({ referenceId, name, pan, mobile, dateOfBirth, gender }) {
  const missing = [];
  const fullName = String(name || '').trim();
  const panNorm = String(pan || '')
    .toUpperCase()
    .replace(/\s+/g, '');
  const mobileNorm = String(mobile || '').replace(/\D/g, '').slice(-10);
  const dob = String(dateOfBirth || '').trim();
  const genderNorm = normalizeVioGender(gender);

  if (!fullName) missing.push('name');
  if (!panNorm || !/^[A-Z]{5}\d{4}[A-Z]$/.test(panNorm)) missing.push('pan');
  if (!mobileNorm || !/^\d{10}$/.test(mobileNorm)) missing.push('mobile');
  if (!dob) missing.push('dateOfBirth');
  if (!genderNorm) missing.push('gender');
  if (!referenceId) missing.push('reference_id');

  if (missing.length) {
    const err = new Error(`Missing or invalid CIBIL fields: ${missing.join(', ')}`);
    err.code = 'VIO_CIBIL_MISSING_FIELDS';
    err.missing = missing;
    throw err;
  }

  return {
    reference_id: String(referenceId).slice(0, 255),
    input: {
      name: fullName,
      pan: panNorm,
      mobile: mobileNorm,
      dateOfBirth: dob,
      gender: genderNorm,
      consent: 'Y',
    },
  };
}

function normalizeVioGender(g) {
  const v = String(g || '').trim().toLowerCase();
  if (v === 'm' || v === 'male') return 'Male';
  if (v === 'f' || v === 'female') return 'Female';
  if (v === 'o' || v === 'other') return 'Other';
  if (v === 'male' || v === 'female' || v === 'other') {
    return v.charAt(0).toUpperCase() + v.slice(1);
  }
  return null;
}

function extractCheckId(body) {
  if (!body || typeof body !== 'object') return null;
  return (
    body.id ||
    body.check_id ||
    body.checkId ||
    body.data?.id ||
    body.data?.check_id ||
    body.data?.checkId ||
    null
  );
}

function normalizeStatus(raw) {
  const s = String(raw || '').toLowerCase();
  if (['completed', 'complete', 'success', 'succeeded', 'done'].includes(s)) return 'completed';
  if (['failed', 'failure', 'error', 'cancelled', 'canceled'].includes(s)) return 'failed';
  if (['queued', 'pending', 'processing', 'in_progress', 'running', 'submitted'].includes(s)) {
    return 'pending';
  }
  return s || 'pending';
}

/** True when this object looks like the CIBIL result payload (not a check envelope). */
function isCibilResultPayload(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  return Boolean(
    obj.htmlUrl ||
      obj.html_url ||
      obj.cibilData ||
      obj.cibil_data ||
      obj.GetCustomerAssetsResponse
  );
}

/**
 * Peel nested `.data` / `.result` wrappers until htmlUrl / cibilData is found.
 * Portal Result shape is often `{ data: { htmlUrl, cibilData } }` under the check body.
 */
function unwrapCheckPayload(body, { log = false } = {}) {
  if (!body || typeof body !== 'object') return body || null;
  let cur = body;
  let peeled = 0;
  const maxPeel = 5;
  while (cur && typeof cur === 'object' && !Array.isArray(cur) && peeled < maxPeel) {
    if (isCibilResultPayload(cur)) {
      if (log && peeled > 0) {
        console.info(`[VioCIBIL] unwrapped ${peeled} nested data/result layer(s)`);
      }
      return cur;
    }
    const next = cur.data || cur.result;
    if (!next || typeof next !== 'object' || next === cur) break;
    cur = next;
    peeled += 1;
  }
  if (log && peeled > 0) {
    console.info(`[VioCIBIL] unwrapped ${peeled} nested data/result layer(s) (no payload markers)`);
  }
  return cur;
}

/**
 * POST /checks/cibil — queues the check (typically 202).
 */
async function submitCibilCheck(payload) {
  assertConfigured();
  const url = `${baseUrl()}/checks/cibil`;
  try {
    const res = await httpClient.post(url, payload, { headers: authHeaders() });
    const httpStatus = res.status;
    const data = res.data;
    const checkId = extractCheckId(data);
    if (!checkId) {
      const err = new Error('Vio CIBIL submit did not return a check id');
      err.code = 'VIO_CIBIL_NO_CHECK_ID';
      err.httpStatus = httpStatus;
      err.response = data;
      throw err;
    }
    return {
      httpStatus,
      checkId: String(checkId),
      status: normalizeStatus(data?.status || data?.data?.status),
      raw: data,
    };
  } catch (err) {
    if (err.code?.startsWith('VIO_')) throw err;
    const status = err.response?.status;
    const body = err.response?.data;
    const message =
      body?.error?.message ||
      body?.message ||
      body?.error ||
      err.message ||
      'Vio CIBIL submit failed';
    const wrapped = new Error(typeof message === 'string' ? message : 'Vio CIBIL submit failed');
    wrapped.code = 'VIO_CIBIL_SUBMIT_FAILED';
    wrapped.httpStatus = status;
    wrapped.response = body;
    throw wrapped;
  }
}

/**
 * GET /checks/{id}
 */
async function getCheck(checkId) {
  assertConfigured();
  const url = `${baseUrl()}/checks/${encodeURIComponent(checkId)}`;
  try {
    const res = await httpClient.get(url, { headers: authHeaders() });
    const data = res.data || {};
    const status = normalizeStatus(data.status || data.data?.status);
    const errorMsg =
      data.error?.message ||
      data.error ||
      (typeof data.message === 'string' && !data.data && !data.result ? data.message : null) ||
      data.data?.error?.message ||
      data.data?.error ||
      null;
    const payload = unwrapCheckPayload(data, { log: true });
    return {
      httpStatus: res.status,
      checkId: String(checkId),
      status,
      error: typeof errorMsg === 'string' ? errorMsg : null,
      data: payload,
      raw: data,
    };
  } catch (err) {
    if (err.code?.startsWith('VIO_')) throw err;
    const status = err.response?.status;
    const body = err.response?.data;
    const message = body?.error?.message || body?.message || err.message || 'Vio check poll failed';
    const wrapped = new Error(typeof message === 'string' ? message : 'Vio check poll failed');
    wrapped.code = 'VIO_CIBIL_POLL_FAILED';
    wrapped.httpStatus = status;
    wrapped.response = body;
    throw wrapped;
  }
}

/**
 * Submit then poll until completed / failed / timeout.
 */
async function runCibilCheck(input, options = {}) {
  const payload = buildCibilPayload(input);
  const submitted = await submitCibilCheck(payload);

  const intervalMs = options.pollIntervalMs ?? config.vioPollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const timeoutMs = options.pollTimeoutMs ?? config.vioPollTimeoutMs ?? DEFAULT_POLL_TIMEOUT_MS;
  const deadline = Date.now() + timeoutMs;

  let latest = {
    ...submitted,
    data: unwrapCheckPayload(submitted.raw),
  };

  if (latest.status === 'completed' || latest.status === 'failed') {
    return finalizePoll(latest, payload);
  }

  while (Date.now() < deadline) {
    await sleep(intervalMs);
    latest = await getCheck(submitted.checkId);
    if (latest.status === 'completed' || latest.status === 'failed') {
      return finalizePoll(latest, payload);
    }
  }

  const err = new Error(`Vio CIBIL check timed out after ${timeoutMs}ms (id=${submitted.checkId})`);
  err.code = 'VIO_CIBIL_TIMEOUT';
  err.checkId = submitted.checkId;
  throw err;
}

function finalizePoll(latest, payload) {
  if (latest.status === 'failed') {
    const err = new Error(latest.error || 'Vio CIBIL check failed');
    err.code = 'VIO_CIBIL_FAILED';
    err.checkId = latest.checkId;
    err.response = latest.raw;
    throw err;
  }
  const report = unwrapCheckPayload(latest.data || latest.raw);
  return {
    checkId: latest.checkId,
    status: 'completed',
    referenceId: payload.reference_id,
    htmlUrl: report?.htmlUrl || report?.html_url || null,
    cibilData: report?.cibilData || report?.cibil_data || null,
    message: report?.message || null,
    data: report,
    raw: latest.raw,
  };
}

module.exports = {
  buildCibilPayload,
  normalizeVioGender,
  submitCibilCheck,
  getCheck,
  runCibilCheck,
  extractCheckId,
  normalizeStatus,
  unwrapCheckPayload,
  isCibilResultPayload,
  DEFAULT_BASE,
};
