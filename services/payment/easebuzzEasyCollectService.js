const crypto = require('crypto');
const axios = require('axios');
const config = require('../../config/dotenvConfig');

const sha512 = (value) => crypto.createHash('sha512').update(String(value ?? '')).digest('hex');

const easycollectBaseUrl = () => {
  if (config.easebuzzEasycollectBaseUrl) {
    return config.easebuzzEasycollectBaseUrl.replace(/\/$/, '');
  }
  return config.nodeEnv === 'production'
    ? 'https://dashboard.easebuzz.in'
    : 'https://testdashboard.easebuzz.in';
};

function assertReady() {
  if (!config.easebuzzMerchantKey || !config.easebuzzSalt) {
    throw new Error('Easebuzz merchant key and salt are required.');
  }
}

/** Format Date as DD-MM-YYYY */
function formatDate(date) {
  if (!date) return '';
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return String(date);
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  return `${dd}-${mm}-${yyyy}`;
}

/**
 * Create or update an EasyCollect payment link.
 * Supports:
 * - Standard one-time payment link
 * - Partial payment link (accept_partial_payment: true)
 * - Min & Max amount link (with min_amount & max_amount)
 * - Multi-channel delivery (SMS, WhatsApp, Email)
 */
async function createPaymentLink(params) {
  const isMock = config.easebuzzPaymentMockMode || (!config.easebuzzMerchantKey && config.nodeEnv !== 'production');
  if (isMock) {
    const mockTxn = params.merchant_txn || `EC${Date.now()}`;
    const mockAmount = params.amount ? Number(params.amount).toFixed(2) : '10.00';
    const frontendBase = (config.easebuzzFrontendReturnUrl || 'http://localhost:5173').replace(/\/$/, '');
    return {
      status: true,
      data: {
        id: Math.floor(Math.random() * 900000) + 100000,
        name: params.name || 'Customer',
        email: params.email || '',
        amount: mockAmount,
        merchant_txn: mockTxn,
        phone: params.phone || '9999999999',
        payment_made: 0,
        state: 'active',
        sms_count: 1,
        email_count: params.email ? 1 : 0,
        message: params.message || 'Payment link',
        udf1: params.udf1 || '',
        udf2: params.udf2 || '',
        udf3: params.udf3 || '',
        udf4: params.udf4 || '',
        udf5: params.udf5 || '',
        expiry_date: params.expiry_date ? formatDate(params.expiry_date) : '',
        min_amount: params.min_amount ? Number(params.min_amount).toFixed(2) : '0.00',
        max_amount: params.max_amount ? Number(params.max_amount).toFixed(2) : '0.00',
        payment_url: `${frontendBase}/mock-pay?txnid=${encodeURIComponent(mockTxn)}&amount=${mockAmount}&name=${encodeURIComponent(params.name || 'Customer')}`,
      },
      message: 'Link created successfully',
    };
  }

  assertReady();

  const key = config.easebuzzMerchantKey;
  const salt = config.easebuzzSalt;
  const merchant_txn = String(params.merchant_txn || `EC${Date.now()}`);
  const name = String(params.name || '').trim();
  const phone = String(params.phone || '').replace(/\D/g, '').slice(-10);
  const email = String(params.email || '').trim();
  const message = String(params.message || 'Loan Repayment').trim();
  const udf1 = String(params.udf1 || '');
  const udf2 = String(params.udf2 || '');
  const udf3 = String(params.udf3 || '');
  const udf4 = String(params.udf4 || '');
  const udf5 = String(params.udf5 || '');

  const hasMinMax = Boolean(params.min_amount && params.max_amount);
  let hash = '';

  const body = {
    key,
    merchant_txn,
    name,
    phone,
    email,
    message,
    udf1,
    udf2,
    udf3,
    udf4,
    udf5,
  };

  if (params.expiry_date) {
    body.expiry_date = typeof params.expiry_date === 'string'
      ? params.expiry_date
      : formatDate(params.expiry_date);
  }

  // Operation / notification templates
  const channels = Array.isArray(params.channels) && params.channels.length > 0
    ? params.channels
    : ['sms', 'whatsapp'];
  body.operation = channels.map((c) => ({
    type: c,
    template: `Default ${c} template`,
  }));

  if (hasMinMax) {
    const min_amount = Number(params.min_amount).toFixed(2);
    const max_amount = Number(params.max_amount).toFixed(2);
    body.min_amount = min_amount;
    body.max_amount = max_amount;
    body.accept_partial_payment = true;

    // Hash sequence: key|merchant_txn|name|email|phone|min_amount|max_amount|udf1|udf2|udf3|udf4|udf5|message|salt
    const rawHash = [
      key, merchant_txn, name, email, phone,
      min_amount, max_amount,
      udf1, udf2, udf3, udf4, udf5,
      message, salt,
    ].join('|');
    hash = sha512(rawHash);
  } else {
    const amount = Number(params.amount).toFixed(2);
    body.amount = amount;

    if (params.accept_partial_payment) {
      body.accept_partial_payment = true;
      if (params.split_percentage) body.split_percentage = params.split_percentage;
      if (params.sub_merchant_id || config.easebuzzSubMerchantId) {
        body.sub_merchant_id = params.sub_merchant_id || config.easebuzzSubMerchantId;
      }
    }

    // Hash sequence: key|merchant_txn|name|email|phone|amount|udf1|udf2|udf3|udf4|udf5|message|salt
    const rawHash = [
      key, merchant_txn, name, email, phone,
      amount,
      udf1, udf2, udf3, udf4, udf5,
      message, salt,
    ].join('|');
    hash = sha512(rawHash);
  }

  body.hash = hash;
  if (params.update) body.update = true;
  if (typeof params.active === 'boolean') body.active = params.active;

  const url = `${easycollectBaseUrl()}/easycollect/v1/create`;
  const response = await axios.post(url, body, {
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    timeout: 20000,
  });

  const payload = response.data || {};
  if (!payload.status || !payload.data) {
    throw new Error(payload.message || 'Easebuzz EasyCollect could not create payment link.');
  }

  return payload;
}

/**
 * Get status of an EasyCollect link.
 * Hash sequence: key|merchant_txn|salt
 */
async function getPaymentLinkStatus(merchant_txn) {
  const isMock = config.easebuzzPaymentMockMode || (!config.easebuzzMerchantKey && config.nodeEnv !== 'production');
  if (isMock) {
    return {
      status: true,
      data: {
        id: 1,
        name: 'Mock Customer',
        merchant_txn,
        amount: '100.00',
        payment_made: 0,
        state: 'active',
        sms_count: 1,
        email_count: 0,
      },
      message: 'Mock status',
    };
  }

  assertReady();
  const key = config.easebuzzMerchantKey;
  const salt = config.easebuzzSalt;
  const hash = sha512(`${key}|${merchant_txn}|${salt}`);

  const url = `${easycollectBaseUrl()}/easycollect/v1/get`;
  const response = await axios.get(url, {
    params: {
      key,
      merchant_txn,
      hash,
    },
    headers: {
      Accept: 'application/json',
    },
    timeout: 20000,
  });

  return response.data;
}

/**
 * Deactivate or update an existing EasyCollect link.
 */
async function updatePaymentLink(params) {
  return createPaymentLink({
    ...params,
    update: true,
    active: typeof params.active === 'boolean' ? params.active : true,
  });
}

/**
 * Verify webhook hash received from Easebuzz for EasyCollect transactions.
 * Sequence: salt|status|udf10|udf9|...|udf1|email|firstname|productinfo|amount|txnid|key
 */
function verifyResponseHash(payload) {
  if (!payload?.hash || !payload?.status || !payload?.txnid) return false;
  const fields = [
    config.easebuzzSalt, payload.status,
    ...Array.from({ length: 10 }, (_, i) => payload[`udf${10 - i}`] || ''),
    payload.email || '', payload.firstname || '', payload.productinfo || '',
    payload.amount || '', payload.txnid, payload.key || config.easebuzzMerchantKey,
  ];
  const expected = sha512(fields.join('|'));
  const actual = String(payload.hash).toLowerCase();
  return actual.length === expected.length && crypto.timingSafeEqual(Buffer.from(actual), Buffer.from(expected));
}

module.exports = {
  createPaymentLink,
  getPaymentLinkStatus,
  updatePaymentLink,
  verifyResponseHash,
  easycollectBaseUrl,
  formatDate,
};
