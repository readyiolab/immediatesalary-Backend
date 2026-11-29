/**
 * Digitap DigiLocker client (Integration Guide v2.5).
 * Base: https://api.digitap.ai (prod) | https://apidemo.digitap.work (UAT)
 * Auth: Basic base64(client_id:client_secret)
 *
 * Never logs Aadhaar, PAN, address, or image payloads.
 */
const axios = require('axios');
const config = require('../../config/dotenvConfig');
const { CircuitBreaker, createRetriableAxios } = require('../../utils/infra/retry');

const digilockerCircuit = new CircuitBreaker({
  name: 'DigitapDigilocker',
  failureThreshold: 4,
  resetTimeout: 60000,
});

const httpClient = createRetriableAxios({
  timeout: 60000,
  maxAttempts: 3,
  baseDelay: 1000,
  context: 'DigitapDigilockerHTTP',
});

function clientId() {
  return String(config.digitapDigilockerClientId || config.digitapClientId || '').trim();
}

function clientSecret() {
  return String(config.digitapDigilockerClientSecret || config.digitapClientSecret || '').trim();
}

function apiBase() {
  return String(config.digitapDigilockerBaseUrl || 'https://apidemo.digitap.work').replace(/\/$/, '');
}

function basicAuthHeader() {
  return `Basic ${Buffer.from(`${clientId()}:${clientSecret()}`, 'utf8').toString('base64')}`;
}

function assertLiveReady() {
  if (!config.digitapDigilockerLiveEnabled) {
    const err = new Error(
      'Digitap DigiLocker is not live-enabled. Set DIGITAP_DIGILOCKER_LIVE_ENABLED=true.'
    );
    err.code = 'DIGITAP_DIGILOCKER_NOT_LIVE';
    throw err;
  }
  if (!clientId() || !clientSecret()) {
    const err = new Error(
      'Digitap DigiLocker credentials missing (DIGITAP_DIGILOCKER_CLIENT_ID/SECRET or DIGITAP_CLIENT_ID/SECRET).'
    );
    err.code = 'DIGITAP_DIGILOCKER_CONFIG';
    throw err;
  }
}

const DIGILOCKER_BUSY_MESSAGE =
  'Aadhaar / DigiLocker is temporarily unavailable. Wait a minute and try Start Aadhaar again.';

function digilockerCircuitOpenError() {
  const err = new Error(DIGILOCKER_BUSY_MESSAGE);
  err.code = 'DIGITAP_DIGILOCKER_CIRCUIT_OPEN';
  err.status = 503;
  return err;
}

function throwIfCircuitOpen() {
  if (digilockerCircuit.canRequest()) return;
  console.warn('[CircuitBreaker:DigitapDigilocker] Circuit is OPEN, rejecting request');
  throw digilockerCircuitOpenError();
}

function mapHttpError(error, fallback) {
  const data = error.response?.data;
  let msg =
    (typeof data === 'object' && (data.msg || data.message || data.error)) ||
    error.message ||
    fallback;
  const raw = String(msg);
  if (/PULL_ALL_DOCS/i.test(raw) || /requiredDocs/i.test(raw)) {
    msg =
      'Digitap DigiLocker rejected requiredDocs (PULL_ALL_DOCS not ACTIVE). ' +
      'Omit DIGITAP_DIGILOCKER_REQUIRED_DOCS or ask Digitap to enable PULL_ALL_DOCS. ' +
      `(${raw})`;
  }
  const err = new Error(String(msg));
  err.code = data?.errorCode || data?.code || 'DIGITAP_DIGILOCKER_HTTP';
  err.status = error.response?.status;
  err.digitap = data;
  return err;
}

async function postJson(path, body) {
  assertLiveReady();
  throwIfCircuitOpen();
  try {
    const response = await httpClient.post(`${apiBase()}${path}`, body, {
      headers: {
        'Content-Type': 'application/json',
        Authorization: basicAuthHeader(),
        accept: 'application/json',
      },
    });
    digilockerCircuit.recordSuccess();
    return response.data;
  } catch (error) {
    digilockerCircuit.recordFailure();
    throw mapHttpError(error, `Digitap DigiLocker request failed: ${path}`);
  }
}

/**
 * Generate DigiLocker hosted URL for customer consent.
 * @returns {{ transactionId, url, kycUrl, raw }}
 */
async function generateUrl({
  uid,
  firstName,
  lastName,
  mobile,
  emailId,
  redirectionUrl,
  webhookUrl,
  requiredDocs,
  isHideExplanationScreen,
  isSendOtp,
  failOnDocNotFound,
  expiry,
  serviceId,
} = {}) {
  if (!uid) {
    const err = new Error('Digitap DigiLocker uid is required');
    err.code = 'DIGITAP_DIGILOCKER_UID';
    throw err;
  }

  const payload = {
    serviceId: serviceId != null ? serviceId : config.digitapDigilockerServiceId || 4,
    uid: String(uid).slice(0, 60),
    isHideExplanationScreen:
      isHideExplanationScreen != null
        ? !!isHideExplanationScreen
        : config.digitapDigilockerHideExplanation !== false,
    redirectionUrl: redirectionUrl || config.digitapDigilockerRedirectUrl,
    webhookUrl: webhookUrl || config.digitapDigilockerWebhookUrl,
  };

  // requiredDocs needs Digitap enterprise config PULL_ALL_DOCS = ACTIVE.
  // Hard gate: never send unless DIGITAP_DIGILOCKER_USE_REQUIRED_DOCS=true (even if REQUIRED_DOCS is set in .env).
  const useRequiredDocs = config.digitapDigilockerUseRequiredDocs === true;
  if (useRequiredDocs) {
    const docs =
      requiredDocs != null
        ? String(requiredDocs).trim()
        : String(config.digitapDigilockerRequiredDocs || '').trim();
    if (docs) payload.requiredDocs = docs;
  }

  const shouldFailOnMissing =
    failOnDocNotFound != null
      ? !!failOnDocNotFound
      : !!config.digitapDigilockerFailOnDocNotFound;
  if (shouldFailOnMissing) {
    payload.failOnDocNotFound = true;
  }

  if (firstName) payload.firstName = String(firstName).slice(0, 45);
  if (lastName) payload.lastName = String(lastName).slice(0, 45);
  if (mobile) {
    const digits = String(mobile).replace(/\D/g, '').slice(-10);
    if (digits.length === 10) {
      payload.mobile = digits;
      payload.isSendOtp =
        isSendOtp != null ? !!isSendOtp : config.digitapDigilockerSendSms !== false;
    }
  }
  if (emailId) payload.emailId = String(emailId);
  if (expiry != null) payload.expiry = String(expiry);

  // Safe debug: keys only (no Aadhaar/PAN/name/mobile values)
  console.info('[DigitapDigilocker] generate-url keys:', Object.keys(payload).join(','), {
    serviceId: payload.serviceId,
    hasMobile: Boolean(payload.mobile),
    hasRequiredDocs: Object.prototype.hasOwnProperty.call(payload, 'requiredDocs'),
    hasFailOnDocNotFound: Object.prototype.hasOwnProperty.call(payload, 'failOnDocNotFound'),
  });

  const data = await postJson('/ent/v1/kyc/generate-url', payload);
  const model = data?.model || {};
  if (!model.transactionId) {
    const err = new Error(data?.msg || 'Digitap DigiLocker did not return transactionId');
    err.code = 'DIGITAP_DIGILOCKER_NO_TXN';
    err.digitap = data;
    throw err;
  }

  return {
    transactionId: String(model.transactionId),
    url: model.url || null,
    kycUrl: model.kycUrl || null,
    raw: data,
  };
}

async function getDetails(transactionId) {
  if (!transactionId) {
    const err = new Error('transactionId is required');
    err.code = 'DIGITAP_DIGILOCKER_TXN';
    throw err;
  }
  const data = await postJson('/ent/v1/kyc/get-digilocker-details', {
    transactionId: String(transactionId),
  });
  return {
    code: data?.code,
    model: data?.model || null,
    msg: data?.msg,
    errorCode: data?.errorCode,
    raw: data,
  };
}

async function listDocs(transactionId) {
  if (!transactionId) {
    const err = new Error('transactionId is required');
    err.code = 'DIGITAP_DIGILOCKER_TXN';
    throw err;
  }
  const data = await postJson('/ent/v1/digilocker/list-docs', {
    transactionId: String(transactionId),
  });
  return {
    code: data?.code,
    model: Array.isArray(data?.model) ? data.model : [],
    msg: data?.msg,
    raw: data,
  };
}

module.exports = {
  generateUrl,
  getDetails,
  listDocs,
  assertLiveReady,
  apiBase,
  clientId,
  DIGILOCKER_BUSY_MESSAGE,
};
