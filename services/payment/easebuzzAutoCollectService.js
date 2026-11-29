/**
 * Easebuzz AutoCollect (eNACH / UPI 2.0 / SI) API client.
 * Fully aligned with official Easebuzz AutoCollect specs:
 * - Access Key Generation (/autocollect/v1/access-key/generate/)
 * - Seamless Mandate Registration Form Submit (/autocollect/v1/mandate/)
 * - Mandate Retrieve (/autocollect/v1/mandate/{transaction_id})
 * - Mandate List (/autocollect/v1/mandate/)
 * - Debit Request Initiate (eNACH: /mandate/presentment/, UPI/SI: /mandate/execute/)
 * - Debit Request Retrieve (/autocollect/v1/mandate/presentment/{id_or_mrn})
 * - Debit Request List (/autocollect/v1/mandate/presentment/)
 */
const axios = require('axios');
const crypto = require('crypto');
const moment = require('moment');
const config = require('../../config/dotenvConfig');
const {
  indiaCivilDate,
  indiaTodayISO,
  addCalendarDays,
} = require('../../utils/date/indiaCalendar');

const sha512 = (value) => crypto.createHash('sha512').update(String(value ?? ''), 'utf8').digest('hex');
const sha256 = (value) => crypto.createHash('sha256').update(String(value ?? ''), 'utf8').digest();

function assertReady() {
  if (config.easebuzzAutoCollectMockMode) return;
  if (!config.easebuzzAutoCollectEnabled) {
    throw new Error('Easebuzz AutoCollect is disabled. Set EASEBUZZ_AUTOCOLLECT_ENABLED=true.');
  }
  if (!config.easebuzzMerchantKey || !config.easebuzzSalt) {
    throw new Error('Easebuzz merchant key and salt are required.');
  }
}

/** Easebuzz eNACH presentment requires a future calendar date (not today). IST tomorrow. */
function defaultPresentmentDate(from = null) {
  if (from) {
    const base = indiaCivilDate(from) || indiaTodayISO();
    return addCalendarDays(base, 1);
  }
  return addCalendarDays(indiaTodayISO(), 1);
}

/**
 * Present on EMI due_date when it is strictly after India today.
 * Overdue / due-today → tomorrow (Easebuzz forbids presentment_date = today).
 * @param {string|Date|null|undefined} dueDate
 * @param {Date} [now]
 * @returns {string} YYYY-MM-DD
 */
function resolvePresentmentDate(dueDate, now = new Date()) {
  const today = indiaTodayISO(now);
  const tomorrow = addCalendarDays(today, 1);
  const due = indiaCivilDate(dueDate);
  if (due && due > today) return due;
  return tomorrow;
}

/**
 * AES-256-CBC Encryption for sensitive account details:
 * Official Easebuzz specification:
 * Key: First 32 hex chars of SHA-256(merchant_key)
 * IV:  First 16 hex chars of SHA-256(salt)
 */
function encrypt(value) {
  const keyHex = crypto.createHash('sha256').update(String(config.easebuzzMerchantKey || ''), 'utf8').digest('hex').slice(0, 32);
  const ivHex = crypto.createHash('sha256').update(String(config.easebuzzSalt || ''), 'utf8').digest('hex').slice(0, 16);
  const cipher = crypto.createCipheriv('aes-256-cbc', Buffer.from(keyHex, 'utf8'), Buffer.from(ivHex, 'utf8'));
  return Buffer.concat([cipher.update(String(value ?? ''), 'utf8'), cipher.final()]).toString('base64');
}

function decrypt(value) {
  const keyHex = crypto.createHash('sha256').update(String(config.easebuzzMerchantKey || ''), 'utf8').digest('hex').slice(0, 32);
  const ivHex = crypto.createHash('sha256').update(String(config.easebuzzSalt || ''), 'utf8').digest('hex').slice(0, 16);
  const decipher = crypto.createDecipheriv('aes-256-cbc', Buffer.from(keyHex, 'utf8'), Buffer.from(ivHex, 'utf8'));
  return Buffer.concat([decipher.update(Buffer.from(value, 'base64')), decipher.final()]).toString('utf8');
}

function endpoint(path) {
  return `${String(config.easebuzzAutoCollectBaseUrl || 'https://api.easebuzz.in').replace(/\/$/, '')}${path}`;
}

function callbackUrl(result, transactionId) {
  const configured = result === 'success' ? config.easebuzzMandateSuccessUrl : config.easebuzzMandateFailureUrl;
  const base = configured || `${String(process.env.API_PUBLIC_URL || '').replace(/\/$/, '')}/api/v1/payment/easebuzz/autocollect/webhook`;
  const url = new URL(base);
  url.searchParams.set('result', result);
  url.searchParams.set('merchant_transaction_id', transactionId);
  return url.toString();
}

function headers(hash, contentType = 'application/json') {
  return {
    Authorization: hash,
    'X-EB-MERCHANT-KEY': config.easebuzzMerchantKey,
    ...(config.easebuzzSubMerchantId ? { 'X-EB-SUB-MERCHANT-ID': config.easebuzzSubMerchantId } : {}),
    'Content-Type': contentType,
    Accept: 'application/json',
  };
}

async function postJson(path, body, hash) {
  assertReady();
  try {
    const response = await axios.post(endpoint(path), body, { headers: headers(hash), timeout: 45000 });
    return response.data;
  } catch (err) {
    console.error(`[EasebuzzAutoCollect] POST ${path} error:`, err.response?.status, JSON.stringify(err.response?.data || err.message));
    throw err;
  }
}

/**
 * 1. Generate Access Key (eNACH / UPI 2.0 / SI)
 * Endpoint: POST /autocollect/v1/access-key/generate/
 * Auth: sha512(key|amount|transaction_id|salt)
 */
async function generateAccessKey({
  transactionId,
  amount,
  email,
  phone,
  startDate,
  endDate,
  frequency = 'monthly',
  amountRule = 'MAX',
  paymentModes = ['EN'],
  requestType = 'SEAMLESS',
}) {
  assertReady();
  if (config.easebuzzAutoCollectMockMode) {
    return {
      access_key: `MOCK-${transactionId}`,
      transaction_id: transactionId,
      mock: true,
      success: true,
      request_id: `REQ-${Date.now()}`,
    };
  }

  const cleanPhone = String(phone || '').replace(/\D/g, '').slice(-10);
  const formattedAmount = Number(Number(amount).toFixed(2));
  const formattedStartDate = moment(startDate).isValid()
    ? moment(startDate).format('YYYY-MM-DD')
    : moment().add(1, 'day').format('YYYY-MM-DD');
  const formattedEndDate = moment(endDate).isValid()
    ? moment(endDate).format('YYYY-MM-DD')
    : moment().add(30, 'years').format('YYYY-MM-DD');

  const body = {
    key: config.easebuzzMerchantKey,
    transaction_id: transactionId,
    success_url: callbackUrl('success', transactionId),
    failure_url: callbackUrl('failure', transactionId),
    request_type: requestType,
    amount: formattedAmount,
    email: String(email || '').trim(),
    phone: cleanPhone,
    start_date: formattedStartDate,
    end_date: formattedEndDate,
    frequency,
    amount_rule: amountRule,
    payment_modes: paymentModes,
  };

  if (config.easebuzzSubMerchantId) body.submerchant_id = config.easebuzzSubMerchantId;

  // Hash sequence: key|amount|transaction_id|salt
  const hash = sha512(`${config.easebuzzMerchantKey}|${formattedAmount}|${transactionId}|${config.easebuzzSalt}`);
  return postJson('/autocollect/v1/access-key/generate/', body, hash);
}

/**
 * 2. Mandate Creation Form Builder (Seamless & Non-Seamless)
 * AES encrypted account details with sha512 hash:
 * eNACH/UPI: <key>|<account_number>|<ifsc>|<upi_handle>|<salt>
 */
function buildMandateForm({
  accessKey,
  accountNumber,
  accountType,
  accountHolderName,
  ifsc,
  mandateType = 'ENACH',
  authMode,
  isIos = 'false',
}) {
  const cleanAccount = String(accountNumber || '').replace(/\s+/g, '');
  const encryptedAccount = encrypt(cleanAccount);
  const rawAccountType = String(accountType || 'savings').toLowerCase();
  const normalizedAccountType = rawAccountType.includes('current') || rawAccountType === 'ca' ? 'current' : 'savings';
  const encryptedType = encrypt(normalizedAccountType);
  const cleanName = String(accountHolderName || 'Customer').replace(/[^A-Za-z\s]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40) || 'Customer';
  const encryptedName = encrypt(cleanName);
  const ifscCode = String(ifsc || '').trim().toUpperCase();

  const validAuthModes = ['netbanking', 'debit_card', 'aadhaar', 'physical', 'esign'];
  const normalizedAuthMode = validAuthModes.includes(String(authMode || '').toLowerCase())
    ? String(authMode).toLowerCase()
    : undefined;

  // Hash sequence for UPI & ENACH: key|account_number|ifsc|upi_handle|salt
  const hash = sha512(`${config.easebuzzMerchantKey}|${encryptedAccount}|${ifscCode}||${config.easebuzzSalt}`);

  return {
    action: endpoint('/autocollect/v1/mandate/'),
    authorization: hash,
    fields: {
      key: config.easebuzzMerchantKey,
      access_key: accessKey,
      mandate_type: mandateType,
      account_number: encryptedAccount,
      account_type: encryptedType,
      account_holder_name: encryptedName,
      ifsc: ifscCode,
      bank_code: ifscCode.slice(0, 4),
      ...(normalizedAuthMode ? { auth_mode: normalizedAuthMode } : {}),
      Authorization: hash,
      is_ios: String(isIos || 'false'),
      ...(config.easebuzzSubMerchantId ? { submerchant_id: config.easebuzzSubMerchantId } : {}),
    },
  };
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Render browser-facing auto-submitting HTML form.
 * Easebuzz eNACH /autocollect/v1/mandate/ endpoint must be POSTed from client browser
 * so Easebuzz can capture client session and transition to bank/NPCI verification.
 */
function renderMandateAutoSubmitForm(form) {
  const targetUrl = form.action?.endsWith('/') ? form.action : `${form.action}/`;
  const fields = form.fields || {};
  const inputHtml = Object.entries(fields)
    .map(([key, val]) => `      <input type="hidden" name="${escapeHtml(key)}" value="${escapeHtml(String(val ?? ''))}" />`)
    .join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Redirecting to Easebuzz eNACH...</title>
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <style>
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      background: #f8fafc;
      color: #1e293b;
      display: flex;
      align-items: center;
      justify-content: center;
      min-height: 100vh;
      margin: 0;
      padding: 20px;
      box-sizing: border-box;
    }
    .card {
      background: #ffffff;
      padding: 32px 24px;
      border-radius: 16px;
      box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.08);
      max-width: 420px;
      width: 100%;
      text-align: center;
    }
    .spinner {
      width: 48px;
      height: 48px;
      margin: 0 auto 20px;
      border: 4px solid #e2e8f0;
      border-top-color: #0f172a;
      border-radius: 50%;
      animation: spin 0.8s linear infinite;
    }
    @keyframes spin {
      to { transform: rotate(360deg); }
    }
    h2 {
      font-size: 19px;
      font-weight: 700;
      margin: 0 0 8px;
      color: #0f172a;
    }
    p {
      font-size: 14px;
      color: #64748b;
      margin: 0 0 24px;
      line-height: 1.5;
    }
    .btn {
      display: inline-block;
      background: #0f172a;
      color: #ffffff;
      font-weight: 600;
      font-size: 14px;
      padding: 12px 24px;
      border-radius: 8px;
      text-decoration: none;
      border: none;
      cursor: pointer;
      width: 100%;
      box-sizing: border-box;
    }
  </style>
</head>
<body>
  <div class="card">
    <div class="spinner"></div>
    <h2>Connecting to Bank Auto-Debit</h2>
    <p>Please wait while we redirect you to Easebuzz to set up your eMandate securely...</p>
    <form id="easebuzz_mandate_form" method="POST" action="${escapeHtml(targetUrl)}">
${inputHtml}
      <noscript>
        <button type="submit" class="btn">Click here to continue to Easebuzz</button>
      </noscript>
    </form>
  </div>
  <script>
    window.addEventListener('load', function() {
      setTimeout(function() {
        var form = document.getElementById('easebuzz_mandate_form');
        if (form) form.submit();
      }, 250);
    });
  </script>
</body>
</html>`;
}

/**
 * Submit the stored mandate form directly to Easebuzz (S2S fallback).
 */
async function submitMandateForm(form) {
  assertReady();
  if (config.easebuzzAutoCollectMockMode) {
    return '<!doctype html><html><body>Mock eNACH authorization. Close this tab and refresh your application.</body></html>';
  }
  const formBody = new URLSearchParams();
  Object.entries(form.fields || {}).forEach(([key, value]) => formBody.set(key, String(value ?? '')));
  const targetUrl = form.action?.endsWith('/') ? form.action : `${form.action}/`;
  try {
    const response = await axios.post(targetUrl, formBody.toString(), {
      headers: {
        Authorization: form.authorization,
        ...(config.easebuzzSubMerchantId ? { 'X-EB-SUB-MERCHANT-ID': config.easebuzzSubMerchantId } : {}),
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'text/html,application/json,*/*',
      },
      maxRedirects: 5,
      timeout: 45000,
      responseType: 'text',
    });
    return typeof response.data === 'string' ? response.data : JSON.stringify(response.data);
  } catch (err) {
    console.error('[EasebuzzAutoCollect] submitMandateForm error:', err.response?.status, err.response?.data || err.message);
    if (err.response?.data) {
      return typeof err.response.data === 'string' ? err.response.data : JSON.stringify(err.response.data);
    }
    throw err;
  }
}

/**
 * 3. Mandate Retrieve (Single Direct Lookup - No N+1)
 * Endpoint: GET /autocollect/v1/mandate/{transaction_id}?key=...
 * Auth Header: sha512(key|transaction_id|salt)
 */
async function retrieveMandate(transactionId) {
  assertReady();
  if (config.easebuzzAutoCollectMockMode) {
    return {
      success: true,
      data: {
        transaction_id: transactionId,
        status: 'authorized',
        umrn: `MOCKUMRN${Date.now()}`,
      },
    };
  }

  const hash = sha512(`${config.easebuzzMerchantKey}|${transactionId}|${config.easebuzzSalt}`);
  const url = `${endpoint(`/autocollect/v1/mandate/${encodeURIComponent(transactionId)}`)}?key=${encodeURIComponent(config.easebuzzMerchantKey)}`;
  const response = await axios.get(url, { headers: headers(hash), timeout: 30000 });
  return response.data;
}

/**
 * 4. Mandate List (eNACH / UPI 2.0 / SI)
 * Endpoint: GET /autocollect/v1/mandate/?key=...
 * Auth Header: sha512(key|created_at_start|created_at_end|created_at|salt)
 */
async function listMandates({
  createdAt = '',
  createdAtStart = '',
  createdAtEnd = '',
  mandateId = '',
  mandateType = '',
  status = '',
  submerchantId = '',
  transactionId = '',
  umrn = '',
  pageSize = '50',
  current = 1,
} = {}) {
  assertReady();
  if (config.easebuzzAutoCollectMockMode) {
    return {
      request_id: `MOCK-REQ-${Date.now()}`,
      results: [
        {
          id: 'UM26MOCK001',
          transaction_id: transactionId || 'DR_MOCK_101',
          start_date: moment().format('YYYY-MM-DD'),
          end_date: moment().add(30, 'years').format('YYYY-MM-DD'),
          frequency: 'as_presented',
          customer_email: 'customer@immediatesalary.com',
          customer_name: 'Test Customer',
          customer_phone: '+91-9876543210',
          amount: 5000,
          status: 'authorized',
          umrn: 'UMNMOCK1234567890',
          mandate_type: mandateType || 'ENACH',
          created_at: moment().format('YYYY-MM-DD HH:mm:ss'),
        },
      ],
      pagination: {
        hasNext: false,
        showing: { from: 1, to: 1 },
      },
    };
  }

  // Either created_at OR (created_at_start AND created_at_end) is required by Easebuzz
  let finalCreatedAt = createdAt ? String(createdAt).trim() : '';
  let finalStart = createdAtStart ? String(createdAtStart).trim() : '';
  let finalEnd = createdAtEnd ? String(createdAtEnd).trim() : '';

  if (!finalCreatedAt && (!finalStart || !finalEnd)) {
    finalStart = moment().subtract(30, 'days').format('YYYY-MM-DD');
    finalEnd = moment().format('YYYY-MM-DD');
  }

  const params = new URLSearchParams({
    key: config.easebuzzMerchantKey,
    pageSize: String(Math.min(100, Math.max(1, Number(pageSize) || 50))),
    current: String(Math.max(1, Number(current) || 1)),
  });

  if (finalCreatedAt) params.set('created_at', finalCreatedAt);
  if (finalStart) params.set('created_at_start', finalStart);
  if (finalEnd) params.set('created_at_end', finalEnd);
  if (mandateId) params.set('mandate_id', String(mandateId).trim());
  if (mandateType) params.set('mandate_type', String(mandateType).trim().toUpperCase());
  if (status) params.set('status', String(status).trim().toLowerCase());
  if (submerchantId || config.easebuzzSubMerchantId) {
    params.set('submerchant_id', String(submerchantId || config.easebuzzSubMerchantId).trim());
  }
  if (transactionId) params.set('transaction_id', String(transactionId).trim());
  if (umrn) params.set('umrn', String(umrn).trim());

  // Match pattern: <key>|<created_at_start>|<created_at_end>|<created_at>|<salt>
  const hash = sha512(`${config.easebuzzMerchantKey}|${finalStart}|${finalEnd}|${finalCreatedAt}|${config.easebuzzSalt}`);
  try {
    const response = await axios.get(`${endpoint('/autocollect/v1/mandate/')}?${params.toString()}`, {
      headers: headers(hash),
      timeout: 45000,
    });
    return response.data;
  } catch (err) {
    console.error('[EasebuzzAutoCollect] listMandates error:', err.response?.status, err.response?.data || err.message);
    throw err;
  }
}

/**
 * Mandate Creation S2S Flow (UPI Server-to-Server Seamless Flow)
 * Endpoint: POST /autocollect/v1/mandate/process/
 * Headers:
 *   Authorization: sha512(key|access_key|upi_handle|salt) (upi_handle is encrypted)
 *   X-EB-MERCHANT-KEY: key
 *   Content-Type: application/json
 */
async function createUpiMandateS2S({
  accessKey,
  accountHolderName,
  upiHandle = '',
  authMode = 'intent',
  isIos = 'false',
}) {
  assertReady();

  if (config.easebuzzAutoCollectMockMode) {
    const mockId = `UM${Date.now()}`;
    return {
      request_id: `MOCK-S2S-${Date.now()}`,
      success: true,
      data: {
        id: mockId,
        transaction_id: `DR_${Date.now()}`,
        status: 'initiated',
        auth_mode: authMode,
        mandate_type: 'UPI',
        intent_uri: `upi://mandate?pa=immediatesalary@yesbank&pn=Immediate Salary&am=1.00&cu=INR&tn=MockMandate`,
        qr_url: `https://api.qrserver.com/v1/create-qr-code/?size=300x300&data=upi%3A%2F%2Fmandate%3Fpa%3Dimmediatesalary%40yesbank`,
      },
    };
  }

  if (!accessKey) {
    throw new Error('access_key is required for UPI Mandate S2S creation.');
  }

  const cleanName = String(accountHolderName || 'Customer')
    .replace(/[^A-Za-z\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40) || 'Customer';

  const encryptedName = encrypt(cleanName);
  const cleanUpi = String(upiHandle || '').trim();
  const encryptedUpi = cleanUpi ? encrypt(cleanUpi) : '';

  const validAuthModes = ['collect_request', 'qr', 'intent'];
  const normalizedAuthMode = validAuthModes.includes(String(authMode).toLowerCase())
    ? String(authMode).toLowerCase()
    : 'intent';

  if (normalizedAuthMode === 'collect_request' && !cleanUpi) {
    throw new Error('upi_handle is required when auth_mode is collect_request.');
  }

  // Authorization: sha512(<key>|<access_key>|<upi_handle>|<salt>)
  const hash = sha512(`${config.easebuzzMerchantKey}|${accessKey}|${encryptedUpi}|${config.easebuzzSalt}`);

  const body = {
    key: config.easebuzzMerchantKey,
    account_holder_name: encryptedName,
    upi_handle: encryptedUpi,
    auth_mode: normalizedAuthMode,
    access_key: accessKey,
    is_ios: String(isIos === true || isIos === 'true'),
  };

  if (config.easebuzzSubMerchantId) {
    body.submerchant_id = config.easebuzzSubMerchantId;
  }

  try {
    const response = await axios.post(endpoint('/autocollect/v1/mandate/process/'), body, {
      headers: headers(hash, 'application/json'),
      timeout: 45000,
    });
    return response.data;
  } catch (err) {
    console.error('[EasebuzzAutoCollect] createUpiMandateS2S error:', err.response?.status, err.response?.data || err.message);
    if (err.response?.data) {
      return err.response.data;
    }
    throw err;
  }
}

/**
 * 5. Debit Request Initiate (eNACH / UPI 2.0 / SI)
 * - eNACH: POST /autocollect/v1/mandate/presentment/
 * - UPI / SI: POST /autocollect/v1/mandate/execute/
 * Auth Header: sha512(key|transaction_id|merchant_request_number|amount|salt)
 */
/**
 * 5. Debit Request Initiate (eNACH / UPI 2.0 / SI)
 * - eNACH: POST /autocollect/v1/mandate/presentment/
 * - UPI / SI: POST /autocollect/v1/mandate/execute/
 * Auth Header: sha512(key|transaction_id|merchant_request_number|amount|salt)
 */
async function initiateDebit({
  transactionId,
  merchantRequestNumber,
  amount,
  mandateType = 'ENACH',
  presentmentDate = null,
  fetchBalance = false,
  forcePresentment = false,
  splitPayments = null,
  udf1 = '',
  udf2 = '',
  udf3 = '',
  udf4 = '',
  udf5 = '',
  udf6 = '',
  udf7 = '',
}) {
  assertReady();
  if (config.easebuzzAutoCollectMockMode) {
    return {
      mock: true,
      request_id: merchantRequestNumber,
      data: {
        id: `UP${Date.now()}`,
        status: 'success',
        amount: Number(amount),
        bank_reference_number: `MOCK_BANK_${Date.now()}`,
        status_at_bank: 'success',
      },
    };
  }

  const formattedAmount = Number(Number(amount).toFixed(2));
  const body = {
    key: config.easebuzzMerchantKey,
    transaction_id: transactionId,
    merchant_request_number: merchantRequestNumber,
    amount: formattedAmount,
  };

  if (presentmentDate) body.presentment_date = moment(presentmentDate).format('YYYY-MM-DD');
  if (fetchBalance !== undefined) body.fetch_balance = Boolean(fetchBalance);
  if (forcePresentment !== undefined) body.force_presentment = Boolean(forcePresentment);
  if (splitPayments) body.split_payments = splitPayments;
  if (udf1) body.udf1 = String(udf1).slice(0, 255);
  if (udf2) body.udf2 = String(udf2).slice(0, 255);
  if (udf3) body.udf3 = String(udf3).slice(0, 255);
  if (udf4) body.udf4 = String(udf4).slice(0, 255);
  if (udf5) body.udf5 = String(udf5).slice(0, 255);
  if (udf6) body.udf6 = String(udf6).slice(0, 255);
  if (udf7) body.udf7 = String(udf7).slice(0, 255);
  if (config.easebuzzSubMerchantId) body.submerchant_id = config.easebuzzSubMerchantId;

  // Hash sequence: key|transaction_id|merchant_request_number|amount|salt
  const hash = sha512(`${config.easebuzzMerchantKey}|${transactionId}|${merchantRequestNumber}|${formattedAmount}|${config.easebuzzSalt}`);
  const isUpiOrSi = String(mandateType).toUpperCase() === 'UPI' || String(mandateType).toUpperCase() === 'SI';
  const path = isUpiOrSi ? '/autocollect/v1/mandate/execute/' : '/autocollect/v1/mandate/presentment/';

  return postJson(path, body, hash);
}

/**
 * 6. Debit Request Retrieve (Single Direct Lookup)
 * Endpoint: GET /autocollect/v1/mandate/presentment/{debit_request_id_or_mrn}?key=...
 * Auth Header: sha512(key|debit_request_id or merchant_request_number|salt)
 */
async function retrieveDebit(debitRequestIdOrMrn) {
  assertReady();
  if (config.easebuzzAutoCollectMockMode) {
    return {
      success: true,
      data: {
        id: `DR_${Date.now()}`,
        merchant_request_number: debitRequestIdOrMrn,
        status: 'success',
        bank_reference_number: `MOCK_BANK_${Date.now()}`,
        status_at_bank: 'success',
      },
    };
  }

  const hash = sha512(`${config.easebuzzMerchantKey}|${debitRequestIdOrMrn}|${config.easebuzzSalt}`);
  const url = `${endpoint(`/autocollect/v1/mandate/presentment/${encodeURIComponent(debitRequestIdOrMrn)}`)}?key=${encodeURIComponent(config.easebuzzMerchantKey)}`;
  const response = await axios.get(url, { headers: headers(hash), timeout: 30000 });
  return response.data;
}

/**
 * 7. Debit Request List (eNACH / UPI 2.0 / SI)
 * Endpoint: GET /autocollect/v1/mandate/presentment/?key=...
 * Auth Header: sha512(key|created_at_start|created_at_end|created_at|salt)
 */
async function listDebits({
  createdAt = '',
  createdAtStart = '',
  createdAtEnd = '',
  mandateId = '',
  mandateTransactionId = '',
  mandateType = '',
  merchantRequestNumber = '',
  status = '',
  umrn = '',
  pageSize = '50',
  current = 1,
} = {}) {
  assertReady();
  if (config.easebuzzAutoCollectMockMode) {
    return {
      request_id: `MOCK-DEBIT-${Date.now()}`,
      results: [
        {
          id: `UP${Date.now()}`,
          pg_transaction_id: `D${Date.now()}`,
          amount: 5000,
          presentment_date: moment().format('YYYY-MM-DD'),
          status: 'success',
          net_amount: 5000,
          transaction_reference_number: `Tnpci${Date.now()}`,
          bank_reference_number: `Bxn${Date.now()}`,
          status_at_bank: 'success',
          merchant_request_number: merchantRequestNumber || `mrn_${Date.now()}`,
          created_at: moment().format('YYYY-MM-DD HH:mm:ss'),
          mandate: {
            mandate_id: mandateId || 'UM26MOCK01',
            transaction_id: mandateTransactionId || 'DR_MOCK_101',
            mandate_type: mandateType || 'ENACH',
          },
          umrn: umrn || 'UMNMOCK1234567890',
        },
      ],
      pagination: {
        hasNext: false,
        showing: { from: 1, to: 1 },
      },
    };
  }

  // Either created_at OR (created_at_start AND created_at_end) is required by Easebuzz
  let finalCreatedAt = createdAt ? String(createdAt).trim() : '';
  let finalStart = createdAtStart ? String(createdAtStart).trim() : '';
  let finalEnd = createdAtEnd ? String(createdAtEnd).trim() : '';

  if (!finalCreatedAt && (!finalStart || !finalEnd)) {
    finalStart = moment().subtract(30, 'days').format('YYYY-MM-DD');
    finalEnd = moment().format('YYYY-MM-DD');
  }

  const params = new URLSearchParams({
    key: config.easebuzzMerchantKey,
    pageSize: String(Math.min(100, Math.max(1, Number(pageSize) || 50))),
    current: String(Math.max(1, Number(current) || 1)),
  });

  if (finalCreatedAt) params.set('created_at', finalCreatedAt);
  if (finalStart) params.set('created_at_start', finalStart);
  if (finalEnd) params.set('created_at_end', finalEnd);
  if (mandateId) params.set('mandate_id', String(mandateId).trim());
  if (mandateTransactionId) params.set('mandate_transaction_id', String(mandateTransactionId).trim());
  if (mandateType) params.set('mandate_type', String(mandateType).trim().toUpperCase());
  if (merchantRequestNumber) params.set('merchant_request_number', String(merchantRequestNumber).trim());
  if (status) params.set('status', String(status).trim());
  if (umrn) params.set('umrn', String(umrn).trim());
  if (config.easebuzzSubMerchantId) params.set('submerchant_id', config.easebuzzSubMerchantId);

  const hash = sha512(`${config.easebuzzMerchantKey}|${finalStart}|${finalEnd}|${finalCreatedAt}|${config.easebuzzSalt}`);
  try {
    const response = await axios.get(`${endpoint('/autocollect/v1/mandate/presentment/')}?${params.toString()}`, {
      headers: headers(hash),
      timeout: 45000,
    });
    return response.data;
  } catch (err) {
    console.error('[EasebuzzAutoCollect] listDebits error:', err.response?.status, err.response?.data || err.message);
    if (err.response?.data) return err.response.data;
    throw err;
  }
}

/**
 * Attempt to cancel / recall a pending eNACH debit presentment.
 *
 * Public Easebuzz AutoCollect docs expose initiate/retrieve/list for presentments.
 * There is no confirmed merchant presentment-cancel API in our integration.
 * Optional override: EASEBUZZ_PRESENTMENT_CANCEL_PATH
 * When unset or provider returns 404/405/501 → providerSupported:false.
 *
 * Auth Cancel (mandate revoke) is intentionally NOT used — that would kill the UMRN.
 */
async function cancelDebitPresentment({
  debitIdOrMrn,
  merchantRequestNumber = null,
  reason = null,
} = {}) {
  const id = String(debitIdOrMrn || merchantRequestNumber || '').trim();
  if (!id) {
    return {
      cancelled: false,
      providerSupported: false,
      reason: 'missing_debit_id',
      message: 'Debit request id or merchant request number is required.',
    };
  }
  assertReady();

  if (config.easebuzzAutoCollectMockMode) {
    return {
      cancelled: true,
      providerSupported: true,
      mock: true,
      debitIdOrMrn: id,
      message: 'Mock presentment cancel succeeded.',
    };
  }

  const cancelPath =
    process.env.EASEBUZZ_PRESENTMENT_CANCEL_PATH ||
    config.easebuzzPresentmentCancelPath ||
    '';

  if (!cancelPath) {
    return {
      cancelled: false,
      providerSupported: false,
      debitIdOrMrn: id,
      reason: 'endpoint_not_configured',
      message:
        'Easebuzz presentment cancel/recall is not configured. Contact Easebuzz to recall this debit, or use local void + ledger adjustment if the bank still debits.',
    };
  }

  try {
    const hash = sha512(`${config.easebuzzMerchantKey}|${id}|${config.easebuzzSalt}`);
    const body = {
      key: config.easebuzzMerchantKey,
      merchant_request_number: id,
      debit_request_id: id,
      reason: reason ? String(reason).slice(0, 255) : undefined,
    };
    if (config.easebuzzSubMerchantId) body.submerchant_id = config.easebuzzSubMerchantId;

    const data = await postJson(cancelPath, body, hash);
    const status = String(data?.status || data?.data?.status || '').toLowerCase();
    const ok =
      data?.success === true ||
      ['cancelled', 'canceled', 'success', 'accepted'].includes(status) ||
      Number(data?.status) === 1;

    return {
      cancelled: ok,
      providerSupported: true,
      debitIdOrMrn: id,
      raw: data,
      message: ok
        ? 'Provider accepted presentment cancel.'
        : (data?.message || 'Provider did not confirm cancel.'),
    };
  } catch (err) {
    const httpStatus = err.response?.status;
    if (httpStatus === 404 || httpStatus === 405 || httpStatus === 501) {
      return {
        cancelled: false,
        providerSupported: false,
        debitIdOrMrn: id,
        reason: 'endpoint_not_available',
        httpStatus,
        message: 'Easebuzz did not expose a presentment cancel endpoint for this merchant.',
        raw: err.response?.data || null,
      };
    }
    return {
      cancelled: false,
      providerSupported: true,
      debitIdOrMrn: id,
      reason: 'provider_error',
      httpStatus,
      message: err.response?.data?.message || err.message || 'Presentment cancel failed',
      raw: err.response?.data || null,
    };
  }
}

/**
 * 8. Create Scheduler (eNACH / UPI / SI)
 * Endpoint: POST /autocollect/v1/scheduler
 * Auth Header: sha512(key|merchant_request_number|salt)
 */
async function createScheduler({ merchantRequestNumber, schedules = [] }) {
  assertReady();
  if (config.easebuzzAutoCollectMockMode) {
    return {
      success: true,
      data: {
        accepted_schedules: schedules.map((s, idx) => ({ id: s.id || String(idx + 1), scheduler_id: `MOCK_SCH_${Date.now()}_${idx}` })),
        rejected_schedules: [],
      },
    };
  }

  if (!merchantRequestNumber) {
    throw new Error('merchant_request_number is required for scheduler creation.');
  }
  if (!Array.isArray(schedules) || schedules.length === 0) {
    throw new Error('At least one schedule object is required (max 10).');
  }

  const hash = sha512(`${config.easebuzzMerchantKey}|${merchantRequestNumber}|${config.easebuzzSalt}`);
  const body = {
    key: config.easebuzzMerchantKey,
    merchant_request_number: merchantRequestNumber,
    schedules: schedules.map((s, i) => ({
      id: String(s.id || i + 1),
      start_date: moment(s.start_date || s.startDate).format('YYYY-MM-DD'),
      frequency: String(s.frequency || 'monthly').toLowerCase(),
      debit_amount: Number(Number(s.debit_amount || s.debitAmount || s.amount).toFixed(2)),
      number_of_debits: Number(s.number_of_debits || s.numberOfDebits || 1),
      mandate_id: String(s.mandate_id || s.mandateId),
    })),
  };
  if (config.easebuzzSubMerchantId) body.submerchant_id = config.easebuzzSubMerchantId;

  return postJson('/autocollect/v1/scheduler', body, hash);
}

/**
 * 9. Update Scheduler Status (Pause / Resume / Cancel)
 * Endpoint: POST /autocollect/v1/scheduler/{scheduler_id}/status_update/
 * Auth Header: sha512(key|scheduler_id|salt)
 */
async function updateSchedulerStatus({ schedulerId, status }) {
  assertReady();
  if (config.easebuzzAutoCollectMockMode) {
    return { success: true, message: `Scheduler Status successfully changed to ${status}` };
  }

  if (!schedulerId) throw new Error('scheduler_id is required.');
  const normalizedStatus = String(status || '').toLowerCase().trim();
  if (!['pause', 'resume', 'cancel'].includes(normalizedStatus)) {
    throw new Error('status must be one of: pause, resume, cancel');
  }

  const hash = sha512(`${config.easebuzzMerchantKey}|${schedulerId}|${config.easebuzzSalt}`);
  const body = {
    key: config.easebuzzMerchantKey,
    status: normalizedStatus,
  };
  if (config.easebuzzSubMerchantId) body.submerchant_id = config.easebuzzSubMerchantId;

  return postJson(`/autocollect/v1/scheduler/${encodeURIComponent(schedulerId)}/status_update/`, body, hash);
}

/**
 * 10. Edit Scheduler (Amount & Debits)
 * Endpoint: POST /autocollect/v1/scheduler/{scheduler_id}/update/
 * Auth Header: sha512(key|scheduler_id|debit_amount|number_of_debits|salt)
 */
async function editScheduler({ schedulerId, debitAmount, numberOfDebits }) {
  assertReady();
  if (config.easebuzzAutoCollectMockMode) {
    return {
      id: schedulerId,
      status: 'active',
      debit_amount: Number(debitAmount),
      number_of_debits: Number(numberOfDebits),
    };
  }

  if (!schedulerId) throw new Error('scheduler_id is required.');
  const formattedAmount = Number(Number(debitAmount).toFixed(2));
  const debitsCount = Number(numberOfDebits);

  const hash = sha512(`${config.easebuzzMerchantKey}|${schedulerId}|${formattedAmount}|${debitsCount}|${config.easebuzzSalt}`);
  const body = {
    key: config.easebuzzMerchantKey,
    debit_amount: formattedAmount,
    number_of_debits: debitsCount,
  };
  if (config.easebuzzSubMerchantId) body.submerchant_id = config.easebuzzSubMerchantId;

  return postJson(`/autocollect/v1/scheduler/${encodeURIComponent(schedulerId)}/update/`, body, hash);
}

/**
 * 11. Scheduler Report Download
 * Endpoint: GET /autocollect/v1/scheduler/{scheduler_id}/report_download/?key=...
 * Auth Header: sha512(key|scheduler_id|salt)
 */
async function downloadSchedulerReport(schedulerId) {
  assertReady();
  const hash = sha512(`${config.easebuzzMerchantKey}|${schedulerId}|${config.easebuzzSalt}`);
  const url = `${endpoint(`/autocollect/v1/scheduler/${encodeURIComponent(schedulerId)}/report_download/`)}?key=${encodeURIComponent(config.easebuzzMerchantKey)}`;
  const response = await axios.get(url, { headers: headers(hash), timeout: 45000 });
  return response.data;
}

module.exports = {
  assertReady,
  defaultPresentmentDate,
  resolvePresentmentDate,
  sha512,
  encrypt,
  decrypt,
  generateAccessKey,
  buildMandateForm,
  renderMandateAutoSubmitForm,
  submitMandateForm,
  retrieveMandate,
  listMandates,
  createUpiMandateS2S,
  initiateDebit,
  retrieveDebit,
  listDebits,
  cancelDebitPresentment,
  createScheduler,
  updateSchedulerStatus,
  editScheduler,
  downloadSchedulerReport,
};
