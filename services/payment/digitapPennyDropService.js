/**
 * Digitap Bank Account Verification (Penny Drop) — Guide v2.2.6
 * Base: https://api.digitap.ai | UAT https://apidemo.digitap.work
 * Auth: ent_authorization = Base64(client_id:client_secret)  (not Authorization: Basic)
 *
 * Never logs account numbers, IFSC, or beneficiary names.
 */
const config = require('../../config/dotenvConfig');
const { CircuitBreaker, createRetriableAxios } = require('../../utils/infra/retry');

const pennyCircuit = new CircuitBreaker({
  name: 'DigitapPennyDrop',
  failureThreshold: 4,
  resetTimeout: 60000,
});

/** Retry only network / timeout / 5xx — never Digitap business declines (digi:*, 4xx). */
function isPennyTransientHttpError(error) {
  if (error?.digitap || error?.code === 'DIGITAP_PENNY_INPUT' || error?.code === 'DIGITAP_PENNY_CONFIG') {
    return false;
  }
  const status = error?.response?.status || error?.status;
  if (status != null && status >= 400 && status < 500) return false;
  const code = String(error?.code || '');
  if (/^digi:/i.test(code) || code === 'DIGITAP_PENNY_SERVICE' || code === 'DIGITAP_PENNY_HTTP') {
    // Service/body errors already handled; only retry if underlying transport failed
    if (error?.response) return status >= 500;
  }
  return (
    code === 'ECONNABORTED' ||
    code === 'ECONNRESET' ||
    code === 'ETIMEDOUT' ||
    code === 'ENOTFOUND' ||
    code === 'EAI_AGAIN' ||
    (typeof status === 'number' && status >= 500) ||
    /timeout|econnreset|socket hang up|network/i.test(String(error?.message || ''))
  );
}

const httpClient = createRetriableAxios({
  timeout: 60000,
  maxAttempts: 2,
  baseDelay: 1000,
  context: 'DigitapPennyHTTP',
  retryIf: isPennyTransientHttpError,
});

function clientId() {
  return String(
    config.digitapPennyClientId ||
      config.digitapDigilockerClientId ||
      config.digitapClientId ||
      ''
  ).trim();
}

function clientSecret() {
  return String(
    config.digitapPennyClientSecret ||
      config.digitapDigilockerClientSecret ||
      config.digitapClientSecret ||
      ''
  ).trim();
}

function apiBase() {
  return String(
    config.digitapPennyBaseUrl ||
      config.digitapDigilockerBaseUrl ||
      'https://apidemo.digitap.work'
  ).replace(/\/$/, '');
}

/** Digitap penny-drop uses ent_authorization (raw Base64 of id:secret). */
function entAuthorizationHeader() {
  return Buffer.from(`${clientId()}:${clientSecret()}`, 'utf8').toString('base64');
}

function assertLiveReady() {
  if (!config.digitapPennyLiveEnabled) {
    const err = new Error(
      'Digitap Penny Drop is not live-enabled. Set DIGITAP_PENNY_LIVE_ENABLED=true.'
    );
    err.code = 'DIGITAP_PENNY_NOT_LIVE';
    throw err;
  }
  if (!clientId() || !clientSecret()) {
    const err = new Error(
      'Digitap Penny Drop credentials missing (DIGITAP_PENNY_CLIENT_ID/SECRET or DigiLocker / DIGITAP_CLIENT_ID/SECRET).'
    );
    err.code = 'DIGITAP_PENNY_CONFIG';
    throw err;
  }
}

function authHeaders() {
  return {
    'Content-Type': 'application/json',
    accept: 'application/json',
    ent_authorization: entAuthorizationHeader(),
  };
}

function mapHttpError(error, fallback) {
  const data = error.response?.data;
  const msg =
    (typeof data === 'object' && (data.message || data.msg || data.error)) ||
    error.message ||
    fallback;
  const err = new Error(String(msg));
  err.code = data?.errorCode || data?.code || 'DIGITAP_PENNY_HTTP';
  err.status = error.response?.status;
  err.digitap = data;
  return err;
}

function normalizeModel(data) {
  const model = data?.model || {};
  const bankDetails = data?.bank_details || data?.ifsc_details || null;
  const status = String(model.status || '').toUpperCase();
  const success = status === 'SUCCESS';
  return {
    success,
    status: status || null,
    code: data?.code != null ? String(data.code) : null,
    clientRefNum: model.clientRefNum || null,
    transactionId: model.transactionId || null,
    beneficiaryName: model.beneficiaryName || null,
    paymentMode: model.paymentMode || null,
    isNameMatch: model.isNameMatch == null ? null : !!model.isNameMatch,
    matchingScore:
      model.matchingScore == null || model.matchingScore === ''
        ? null
        : Number(model.matchingScore),
    subCode: model.subCode || null,
    desc: model.desc || null,
    recommendedAction: model.recommendedAction || null,
    rrn: model.rrn || null,
    bankDetails,
    errorCode: data?.errorCode || null,
    message: data?.message || null,
    raw: data,
  };
}

/**
 * Sync bank account verification.
 * @returns {Promise<ReturnType<typeof normalizeModel>>}
 */
async function checkValid({
  ifsc,
  accNo,
  benificiaryName,
  paymentMode,
  clientRefNum,
} = {}) {
  assertLiveReady();
  if (!ifsc || !accNo) {
    const err = new Error('IFSC and account number are required for Digitap Penny Drop');
    err.code = 'DIGITAP_PENNY_INPUT';
    throw err;
  }

  const body = {
    ifsc: String(ifsc).trim().toUpperCase(),
    accNo: String(accNo).trim(),
    paymentMode: paymentMode || config.digitapPennyPaymentMode || 'IMPSPENNY',
  };
  if (benificiaryName) {
    body.benificiaryName = String(benificiaryName).trim().slice(0, 100);
  }
  if (clientRefNum) {
    // Avoid special chars Digitap rejects: ^ & % ? # /
    body.clientRefNum = String(clientRefNum)
      .replace(/[\^&%?#/]/g, '-')
      .slice(0, 64);
  }

  return pennyCircuit.execute(async () => {
    try {
      const response = await httpClient.post(`${apiBase()}/penny-drop/v2/check-valid`, body, {
        headers: authHeaders(),
        validateStatus: (s) => s >= 200 && s < 600,
      });
      const data = response.data || {};
      if (response.status >= 400 && String(data.code) !== '200') {
        throw Object.assign(new Error(data.message || data.msg || `HTTP ${response.status}`), {
          code: data.errorCode || data.code || 'DIGITAP_PENNY_HTTP',
          status: response.status,
          digitap: data,
        });
      }
      // HTTP 200 with code 500 in body
      if (String(data.code) === '500' || data.errorCode) {
        const err = new Error(data.message || 'Penny drop service error');
        err.code = data.errorCode || 'DIGITAP_PENNY_SERVICE';
        err.digitap = data;
        throw err;
      }
      return normalizeModel(data);
    } catch (error) {
      if (error.code && error.digitap) throw error;
      throw mapHttpError(error, 'Digitap Penny Drop check-valid failed');
    }
  });
}

/**
 * Poll / recover status by transactionId or clientRefNum.
 */
async function checkStatus({ transactionId, clientRefNum } = {}) {
  assertLiveReady();
  if (!transactionId && !clientRefNum) {
    const err = new Error('transactionId or clientRefNum is required for check-status');
    err.code = 'DIGITAP_PENNY_STATUS_INPUT';
    throw err;
  }

  const params = new URLSearchParams();
  if (transactionId) params.set('transactionId', String(transactionId));
  if (clientRefNum) params.set('clientRefNum', String(clientRefNum));

  return pennyCircuit.execute(async () => {
    try {
      const response = await httpClient.get(
        `${apiBase()}/penny-drop/v2/check-status?${params.toString()}`,
        {
          headers: authHeaders(),
          validateStatus: (s) => s >= 200 && s < 600,
        }
      );
      const data = response.data || {};
      if (response.status >= 400 || String(data.code) === '500' || data.errorCode) {
        throw Object.assign(new Error(data.message || `HTTP ${response.status}`), {
          code: data.errorCode || data.code || 'DIGITAP_PENNY_STATUS',
          digitap: data,
        });
      }
      return normalizeModel(data);
    } catch (error) {
      if (error.code && error.digitap) throw error;
      throw mapHttpError(error, 'Digitap Penny Drop check-status failed');
    }
  });
}

module.exports = {
  checkValid,
  checkStatus,
  assertLiveReady,
  apiBase,
  clientId,
  normalizeModel,
};
