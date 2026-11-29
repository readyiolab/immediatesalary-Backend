/**
 * Digitap HTTP transport
 * - CRIF Credit Analytics: HTTP Basic Auth (client_id:client_secret)
 * - Bank Data UI: RSA-OAEP-SHA256 request signing ({ payload, signature })
 *
 * Fail-closed in production when live gates/credentials are missing.
 * Never logs PAN, address, CRIF, or Bank Data payloads.
 */
const crypto = require('crypto');
const config = require('../../config/dotenvConfig');
const { resolveBankAuthMode, resolveBankAuthUsername } = require('./digitapAaMode');
const { CircuitBreaker, createRetriableAxios } = require('../../utils/infra/retry');

const crifCircuit = new CircuitBreaker({
  name: 'DigitapCRIF',
  failureThreshold: 4,
  resetTimeout: 60000,
});

const bankCircuit = new CircuitBreaker({
  name: 'DigitapBankData',
  failureThreshold: 4,
  resetTimeout: 60000,
});

const httpClient = createRetriableAxios({
  timeout: 45000,
  maxAttempts: 3,
  baseDelay: 1000,
  context: 'DigitapHTTP',
});

function assertCreditLiveReady() {
  if (!config.digitapCreditLiveEnabled) {
    const err = new Error(
      'Digitap Credit Analytics is not live-enabled. Set DIGITAP_CREDIT_LIVE_ENABLED=true.'
    );
    err.code = 'DIGITAP_CREDIT_NOT_LIVE';
    throw err;
  }
  if (!config.digitapClientId || !config.digitapClientSecret) {
    const err = new Error('Digitap CRIF credentials missing (DIGITAP_CLIENT_ID / DIGITAP_CLIENT_SECRET).');
    err.code = 'DIGITAP_CREDIT_CONFIG';
    throw err;
  }
}

function assertBankLiveReady() {
  if (!config.digitapBankDataLiveEnabled) {
    const err = new Error(
      'Digitap Bank Data is not live-enabled. Set DIGITAP_BANK_DATA_LIVE_ENABLED=true.'
    );
    err.code = 'DIGITAP_BANK_NOT_LIVE';
    throw err;
  }
  const mode = resolveBankAuthMode();
  if (mode === 'header' || mode === 'signature_secret') {
    const hasToken = Boolean(String(config.digitapBasicAuthToken || process.env.DIGITAP_BASIC_AUTH_TOKEN || '').trim());
    if (!hasToken && (!config.digitapClientId || !config.digitapClientSecret)) {
      const err = new Error(
        'Digitap Bank Data auth missing (DIGITAP_BASIC_AUTH_TOKEN or DIGITAP_CLIENT_ID + DIGITAP_CLIENT_SECRET).'
      );
      err.code = 'DIGITAP_BANK_CONFIG';
      throw err;
    }
    return;
  }
  if (!config.digitapBankClientName || !config.digitapBankPublicKeyBase64) {
    const err = new Error(
      'Digitap Bank Data signing config missing (DIGITAP_BANK_CLIENT_NAME / DIGITAP_BANK_PUBLIC_KEY_BASE64).'
    );
    err.code = 'DIGITAP_BANK_CONFIG';
    throw err;
  }
}

/**
 * Digitap rejects Basic tokens that include shell quotes/backslashes or that omit
 * standard Base64 `=` padding (AccessDenied on generateurl).
 */
function normalizeBasicAuthToken(raw) {
  let token = String(raw || '').trim();
  if (!token) return '';
  token = token.replace(/^Basic\s+/i, '').trim();
  // Strip accidental wrapping quotes / escapes from .env or copied curl headers.
  token = token.replace(/^['"]+|['"]+$/g, '').replace(/\\'/g, '').replace(/\\"/g, '').replace(/\\/g, '');
  token = token.replace(/\s+/g, '');
  const pad = token.length % 4;
  if (pad) token += '='.repeat(4 - pad);
  return token;
}

function resolveBasicAuthToken() {
  const raw = process.env.DIGITAP_BASIC_AUTH_TOKEN || config.digitapBasicAuthToken || '';
  return normalizeBasicAuthToken(raw);
}

function basicAuthHeader() {
  const explicit = resolveBasicAuthToken();
  if (explicit) {
    return `Basic ${explicit}`;
  }
  const token = Buffer.from(
    `${config.digitapClientId}:${config.digitapClientSecret}`,
    'utf8'
  ).toString('base64');
  return `Basic ${token}`;
}

/** Bank Data header auth — same as CRIF: Basic base64(client_id:client_secret). */
function bankBasicAuthHeader() {
  return basicAuthHeader();
}

/**
 * Canonical JSON for Bank Data signing — deterministic stringify of the payload object.
 * Callers must not mutate the returned payload after signing.
 */
function canonicalPayloadJson(payload) {
  return JSON.stringify(payload);
}

function sha256Hex(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function buildPemFromBase64PublicKey(base64Key) {
  const raw = String(base64Key || '').trim();
  if (!raw) {
    throw Object.assign(new Error('Digitap Bank public key is empty'), { code: 'DIGITAP_BANK_CONFIG' });
  }
  if (raw.includes('BEGIN PUBLIC KEY')) {
    return raw;
  }
  const cleaned = raw.replace(/\s+/g, '');
  const decoded = Buffer.from(cleaned, 'base64').toString('utf8');
  if (decoded.includes('BEGIN PUBLIC KEY')) {
    return decoded;
  }
  const lines = cleaned.match(/.{1,64}/g) || [];
  return `-----BEGIN PUBLIC KEY-----\n${lines.join('\n')}\n-----END PUBLIC KEY-----\n`;
}

/**
 * Sign Bank Data payload:
 * 1) JSON.stringify(payload)
 * 2) SHA-256 → lowercase hex
 * 3) RSA-OAEP-SHA256 encrypt the hex string with Digitap public key
 * 4) ciphertext as hex
 */
function signBankPayload(payload) {
  assertBankLiveReady();
  const payloadJson = canonicalPayloadJson(payload);
  const hashHex = sha256Hex(payloadJson);
  const pem = buildPemFromBase64PublicKey(config.digitapBankPublicKeyBase64);
  const encrypted = crypto.publicEncrypt(
    {
      key: pem,
      padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
      oaepHash: 'sha256',
    },
    Buffer.from(hashHex, 'utf8')
  );
  return {
    payload,
    signature: encrypted.toString('hex'),
    _debugHashHex: hashHex, // only for tests; strip before wire if needed
  };
}

function redactError(err) {
  const safe = new Error(err.message || 'Digitap upstream error');
  safe.code = err.code || err.response?.status || 'DIGITAP_UPSTREAM';
  safe.status = err.status || err.response?.status;
  safe.result_code = err.result_code ?? err.response?.data?.result_code ?? err.response?.data?.code ?? null;
  safe.requestId = err.requestId || err.response?.data?.request_id || null;
  safe.vendorMessage = err.vendorMessage || err.response?.data?.message || err.response?.data?.error || null;
  return safe;
}

function isBusinessResultCode(data) {
  const code = Number(data?.result_code ?? data?.code);
  return [101, 102, 103].includes(code);
}

async function postCrif(path, body) {
  assertCreditLiveReady();
  const url = `${config.digitapBaseUrl.replace(/\/$/, '')}${path}`;

  return crifCircuit.execute(async () => {
    try {
      const response = await httpClient.post(url, body, {
        headers: {
          Authorization: basicAuthHeader(),
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        // Business result codes are successful HTTP responses — do not retry them.
        validateStatus: (s) => (s >= 200 && s < 300) || s === 400 || s === 401 || s === 403,
      });

      const data = response.data || {};
      if (response.status >= 400 && !isBusinessResultCode(data)) {
        const vendorMsg = data.message || data.error || null;
        const err = new Error(
          vendorMsg
            ? `Digitap CRIF HTTP ${response.status}: ${vendorMsg}`
            : `Digitap CRIF HTTP ${response.status}: validation/auth failure`
        );
        err.code = 'DIGITAP_CRIF_HTTP';
        err.status = response.status;
        err.requestId = data.request_id || null;
        err.vendorMessage = vendorMsg;
        throw err;
      }
      return { httpStatus: response.status, data };
    } catch (err) {
      // Never retry 101/102/103 — they arrive as 200 with body
      if (isBusinessResultCode(err.response?.data)) {
        return { httpStatus: err.response.status, data: err.response.data };
      }
      throw redactError(err);
    }
  });
}

function signBankPayloadWithSecret(payload, { algorithm = 'hmac_sha256_hash' } = {}) {
  assertBankLiveReady();
  const payloadJson = canonicalPayloadJson(payload);
  const hashHex = sha256Hex(payloadJson);
  const secret = config.digitapClientSecret;
  let signature;
  if (algorithm === 'hmac_sha256_json') {
    signature = crypto.createHmac('sha256', secret).update(payloadJson, 'utf8').digest('hex');
  } else if (algorithm === 'hmac_sha256_client_id') {
    const key = `${config.digitapClientId}:${secret}`;
    signature = crypto.createHmac('sha256', key).update(hashHex, 'utf8').digest('hex');
  } else {
    signature = crypto.createHmac('sha256', secret).update(hashHex, 'utf8').digest('hex');
  }
  return { payload, signature, algorithm };
}

async function postBankSecretSigned(path, payload, { algorithm, useBasicAuth = false } = {}) {
  assertBankLiveReady();
  const url = `${config.digitapBaseUrl.replace(/\/$/, '')}${path}`;
  const signed = signBankPayloadWithSecret(payload, { algorithm });
  const body = { payload: signed.payload, signature: signed.signature };
  const clientName = resolveBankAuthUsername();
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    client_name: clientName,
  };
  if (useBasicAuth) {
    headers.Authorization = bankBasicAuthHeader();
  }

  return bankCircuit.execute(async () => {
    try {
      const response = await httpClient.post(url, body, {
        headers,
        validateStatus: (s) => s >= 200 && s < 600,
      });
      return { httpStatus: response.status, data: response.data || {} };
    } catch (err) {
      throw redactError(err);
    }
  });
}

async function postBankSigned(path, payload) {
  assertBankLiveReady();
  const url = `${config.digitapBaseUrl.replace(/\/$/, '')}${path}`;
  const signed = signBankPayload(payload);
  const body = { payload: signed.payload, signature: signed.signature };

  return bankCircuit.execute(async () => {
    try {
      const response = await httpClient.post(url, body, {
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          client_name: config.digitapBankClientName,
        },
        validateStatus: (s) => s >= 200 && s < 500,
      });
      return { httpStatus: response.status, data: response.data || {} };
    } catch (err) {
      throw redactError(err);
    }
  });
}

/**
 * Bank Data UI — header-based auth (Authorization: Basic client_name:secret).
 * Request body is flat JSON (no payload/signature wrapper).
 */
async function postBankHeader(path, payload) {
  assertBankLiveReady();
  const url = `${config.digitapBaseUrl.replace(/\/$/, '')}${path}`;

  return bankCircuit.execute(async () => {
    try {
      const response = await httpClient.post(url, payload, {
        headers: {
          Authorization: bankBasicAuthHeader(),
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        validateStatus: (s) => s >= 200 && s < 600,
      });
      return { httpStatus: response.status, data: response.data || {} };
    } catch (err) {
      const data = err.response?.data;
      if (data && err.response?.status) {
        const vendorMsg = data.msg || data.message || data.error || null;
        const safe = new Error(
          vendorMsg
            ? `Digitap Bank Data HTTP ${err.response.status}: ${vendorMsg}`
            : err.message || 'Digitap Bank Data upstream error'
        );
        safe.code = data.code || 'DIGITAP_BANK_UPSTREAM';
        safe.httpStatus = err.response.status;
        safe.vendorMessage = vendorMsg;
        throw safe;
      }
      throw redactError(err);
    }
  });
}

/** Route Bank Data calls to signature, secret-signature, or header auth based on env. */
async function postBank(path, payload) {
  const mode = resolveBankAuthMode();
  if (mode === 'header') {
    return postBankHeader(path, payload);
  }
  if (mode === 'signature_secret') {
    const algorithm = process.env.DIGITAP_BANK_SECRET_SIGN_ALGO || 'hmac_sha256_hash';
    const useBasicAuth = process.env.DIGITAP_BANK_SECRET_SIGN_BASIC === 'true';
    return postBankSecretSigned(path, payload, { algorithm, useBasicAuth });
  }
  return postBankSigned(path, payload);
}

/**
 * Resolve delete host: AA PDF uses svcdemo.digitap.ai / svc.digitap.ai
 * (not the .work Bank Data UI host used for generateurl).
 */
function resolveBankDeleteBaseUrl() {
  if (config.digitapBankDeleteBaseUrl) {
    return String(config.digitapBankDeleteBaseUrl).replace(/\/$/, '');
  }
  const base = String(config.digitapBaseUrl || '').toLowerCase();
  if (base.includes('svcdemo') || base.includes('digitap.work')) {
    return 'https://svcdemo.digitap.ai';
  }
  return 'https://svc.digitap.ai';
}

/**
 * Bank Data delete — Basic Auth only; RSA signature is not supported (AA PDF §8).
 */
async function postBankDelete(body) {
  if (!config.digitapClientId || !config.digitapClientSecret) {
    const err = new Error(
      'Digitap delete requires DIGITAP_CLIENT_ID / DIGITAP_CLIENT_SECRET (Basic Auth).'
    );
    err.code = 'DIGITAP_BANK_DELETE_CONFIG';
    throw err;
  }
  const url = `${resolveBankDeleteBaseUrl()}/bank-data/delete`;

  return bankCircuit.execute(async () => {
    try {
      const response = await httpClient.post(url, body, {
        headers: {
          Authorization: basicAuthHeader(),
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        validateStatus: (s) => s >= 200 && s < 500,
      });
      return { httpStatus: response.status, data: response.data || {} };
    } catch (err) {
      throw redactError(err);
    }
  });
}

module.exports = {
  assertCreditLiveReady,
  assertBankLiveReady,
  basicAuthHeader,
  bankBasicAuthHeader,
  canonicalPayloadJson,
  sha256Hex,
  signBankPayload,
  signBankPayloadWithSecret,
  buildPemFromBase64PublicKey,
  resolveBankDeleteBaseUrl,
  postCrif,
  postBank,
  postBankSigned,
  postBankSecretSigned,
  postBankHeader,
  postBankDelete,
  crifCircuit,
  bankCircuit,
  resolveBasicAuthToken,
};
