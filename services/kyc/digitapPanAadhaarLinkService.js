const axios = require('axios');
const crypto = require('crypto');
const config = require('../../config/dotenvConfig');

const ENDPOINT = '/validation/kyc/v1/pan_aadhaar_link';

function apiBase() {
  return String(config.digitapPanAadhaarBaseUrl || '').replace(/\/$/, '');
}

function basicAuthHeader() {
  return `Basic ${Buffer.from(
    `${String(config.digitapClientId || '').trim()}:${String(config.digitapClientSecret || '').trim()}`,
    'utf8'
  ).toString('base64')}`;
}

function inputError(message) {
  const err = new Error(message);
  err.statusCode = 400;
  err.code = 'DIGITAP_PAN_AADHAAR_INPUT';
  return err;
}

function assertReady() {
  if (!String(config.digitapClientId || '').trim() || !String(config.digitapClientSecret || '').trim()) {
    const err = new Error('Digitap PAN-Aadhaar link credentials are not configured.');
    err.statusCode = 503;
    err.code = 'DIGITAP_PAN_AADHAAR_CONFIG';
    throw err;
  }
  if (!apiBase()) {
    const err = new Error('Digitap PAN-Aadhaar link API URL is not configured.');
    err.statusCode = 503;
    err.code = 'DIGITAP_PAN_AADHAAR_CONFIG';
    throw err;
  }
}

/**
 * Validate PAN-Aadhaar linkage. Aadhaar is sent only to Digitap and is never
 * returned, logged, or persisted by this service.
 */
async function verifyPanAadhaarLink({ pan, aadhaar, clientRefNum } = {}) {
  assertReady();

  const panNumber = String(pan || '').trim().toUpperCase();
  if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(panNumber)) {
    throw inputError('Enter a valid 10-character PAN.');
  }

  const aadhaarNumber = String(aadhaar || '').replace(/\D/g, '');
  if (!/^\d{12}$/.test(aadhaarNumber)) {
    throw inputError('Enter a valid 12-digit Aadhaar number.');
  }

  const reference = String(clientRefNum || crypto.randomUUID())
    .replace(/[^a-zA-Z0-9_-]/g, '-')
    .slice(0, 45);
  if (!reference) {
    throw inputError('A client reference number is required.');
  }

  let response;
  try {
    response = await axios.post(
      `${apiBase()}${ENDPOINT}`,
      {
        client_ref_num: reference,
        pan: panNumber,
        aadhaar: aadhaarNumber,
      },
      {
        timeout: 20000,
        headers: {
          'content-type': 'application/json',
          Authorization: basicAuthHeader(),
          accept: 'application/json',
        },
        validateStatus: () => true,
      }
    );
  } catch {
    const err = new Error('Digitap PAN-Aadhaar link check is temporarily unavailable.');
    err.statusCode = 502;
    err.code = 'DIGITAP_PAN_AADHAAR_UPSTREAM';
    throw err;
  }

  const data = response.data && typeof response.data === 'object' ? response.data : {};
  const result = data.result && typeof data.result === 'object' ? data.result : {};
  const httpCode = Number(response.status || data.http_response_code || 0);
  const reportedHttpCode = Number(data.http_response_code || 0);
  if (
    httpCode < 200 ||
    httpCode >= 300 ||
    (reportedHttpCode && (reportedHttpCode < 200 || reportedHttpCode >= 300))
  ) {
    const err = new Error('Digitap PAN-Aadhaar link check failed.');
    err.statusCode = 502;
    err.code = 'DIGITAP_PAN_AADHAAR_HTTP';
    throw err;
  }

  const linkCode = String(result.code || '').trim().toUpperCase() || null;
  const resultCode = Number(data.result_code) || null;
  if (!linkCode || !resultCode) {
    const err = new Error('Digitap returned an incomplete PAN-Aadhaar link result.');
    err.statusCode = 502;
    err.code = 'DIGITAP_PAN_AADHAAR_RESPONSE';
    throw err;
  }
  const inProgress = linkCode === 'LINK-011' || resultCode === 104;
  const linked = linkCode === 'LINK-001' && resultCode === 101;

  return {
    linked,
    inProgress,
    linkCode,
    resultCode,
    requestId: data.request_id || null,
    clientRefNum: data.client_ref_num || reference,
    message:
      String(result.message || '').trim() ||
      (linked
        ? 'PAN is linked to the Aadhaar.'
        : inProgress
          ? 'PAN-Aadhaar link check is in progress.'
          : 'PAN is not linked to the Aadhaar.'),
  };
}

module.exports = { verifyPanAadhaarLink, ENDPOINT };
