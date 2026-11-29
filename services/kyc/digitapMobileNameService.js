/**
 * Digitap Mobile to Name Lookup
 * POST /validation/misc/v1/mobile-name-lookup
 * Hosts: prod https://api.digitap.ai | UAT https://apidemo.digitap.work
 * Auth: Authorization Basic base64(client_id:client_secret)
 *
 * result_code 101 — linked name found
 * result_code 103 — no record (HTTP 200)
 * HTTP 400 — invalid mobile
 */
const axios = require('axios');
const config = require('../../config/dotenvConfig');

const httpClient = axios.create({
  timeout: 15000,
});

function clientId() {
  return String(config.digitapClientId || '').trim();
}

function clientSecret() {
  return String(config.digitapClientSecret || '').trim();
}

function apiBase() {
  return String(
    config.digitapValidationBaseUrl ||
      (process.env.NODE_ENV === 'production'
        ? 'https://api.digitap.ai'
        : 'https://apidemo.digitap.work')
  ).replace(/\/$/, '');
}

function basicAuthHeader() {
  return `Basic ${Buffer.from(`${clientId()}:${clientSecret()}`, 'utf8').toString('base64')}`;
}

function assertReady() {
  if (!clientId() || !clientSecret()) {
    const err = new Error(
      'Digitap credentials missing (DIGITAP_CLIENT_ID / DIGITAP_CLIENT_SECRET).'
    );
    err.statusCode = 503;
    err.code = 'DIGITAP_MOBILE_NAME_CONFIG';
    throw err;
  }
}

function truncateRef(ref) {
  return String(ref || `ref-${Date.now()}`)
    .replace(/[^a-zA-Z0-9_-]/g, '-')
    .slice(0, 50);
}

/**
 * @param {{ clientRefNum: string, mobile: string, name?: string }} input
 */
async function lookupMobileName({ clientRefNum, mobile, name }) {
  assertReady();
  const digits = String(mobile || '').replace(/\D/g, '').slice(-10);
  if (digits.length !== 10) {
    const err = new Error('Invalid mobile number');
    err.statusCode = 400;
    throw err;
  }

  const body = {
    client_ref_num: truncateRef(clientRefNum),
    mobile: digits,
  };
  const trimmedName = String(name || '').trim().slice(0, 100);
  if (trimmedName) body.name = trimmedName;

  let response;
  try {
    response = await httpClient.post(`${apiBase()}/validation/misc/v1/mobile-name-lookup`, body, {
      headers: {
        'content-type': 'application/json',
        Authorization: basicAuthHeader(),
        accept: 'application/json',
      },
      validateStatus: () => true,
    });
  } catch (error) {
    const err = new Error(error.message || 'Mobile name lookup failed');
    err.statusCode = 502;
    err.code = 'DIGITAP_MOBILE_NAME_HTTP';
    throw err;
  }

  const data = response.data && typeof response.data === 'object' ? response.data : {};
  const httpCode = Number(data.http_response_code || response.status || 0);

  if (httpCode === 400) {
    const err = new Error(data.error || data.message || 'Invalid mobile number');
    err.statusCode = 400;
    err.code = 'DIGITAP_MOBILE_NAME_INPUT';
    throw err;
  }

  if (Number(data.result_code) === 103) {
    return {
      found: false,
      mobile_linked_name: null,
      name_match: null,
      name_match_score: null,
      message: data.message || 'No linked name found',
      request_id: data.request_id || null,
    };
  }

  if (httpCode >= 500 || (httpCode && httpCode !== 200)) {
    const err = new Error(data.error || data.message || 'Mobile name lookup failed');
    err.statusCode = httpCode >= 400 && httpCode < 600 ? httpCode : 502;
    err.code = 'DIGITAP_MOBILE_NAME_HTTP';
    throw err;
  }

  if (Number(data.result_code) !== 101) {
    const err = new Error(data.message || data.error || 'Mobile name lookup failed');
    err.statusCode = 502;
    throw err;
  }

  const result = data.result && typeof data.result === 'object' ? data.result : {};
  const hasMatch = Object.prototype.hasOwnProperty.call(result, 'name_match');
  return {
    found: true,
    mobile_linked_name: result.mobile_linked_name || null,
    name_match: hasMatch ? Boolean(result.name_match) : null,
    name_match_score:
      result.name_match_score == null || result.name_match_score === ''
        ? null
        : Number(result.name_match_score),
    message: null,
    request_id: data.request_id || null,
  };
}

module.exports = { lookupMobileName };
