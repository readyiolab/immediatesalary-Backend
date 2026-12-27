/**
 * Razorpay eNACH (emandate) — registration links, tokens, recurring charges.
 */
const config = require('../../config/dotenvConfig');
const razorpayClient = require('./razorpayClient');

function assertReady() {
  if (String(config.nachProvider || '').toLowerCase() !== 'razorpay') {
    // Still allow when keys are present and caller explicitly routes here
    if (!config.razorpayKeyId || !config.razorpayKeySecret) {
      const err = new Error('Razorpay eNACH is not configured. Set NACH_PROVIDER=razorpay and Razorpay keys.');
      err.statusCode = 503;
      throw err;
    }
  }
  razorpayClient.assertKeysConfigured();
}

/**
 * Map Razorpay token / recurring_details to our mandate status.
 * Do NOT treat invoice.paid as registered — only confirmed tokens.
 * @param {object} token
 * @returns {'registered'|'pending'|'failed'|null}
 */
function normalizeTokenStatus(token) {
  if (!token || typeof token !== 'object') return null;

  const recurringStatus = String(
    token.recurring_details?.status || token.recurring_status || ''
  )
    .toLowerCase()
    .trim();
  const tokenStatus = String(token.status || '').toLowerCase().trim();

  if (
    recurringStatus === 'confirmed' ||
    tokenStatus === 'confirmed' ||
    tokenStatus === 'active'
  ) {
    return 'registered';
  }
  if (
    ['rejected', 'cancelled', 'canceled', 'paused', 'deactivated'].includes(recurringStatus) ||
    ['rejected', 'cancelled', 'canceled', 'paused', 'deactivated'].includes(tokenStatus)
  ) {
    return 'failed';
  }
  if (
    ['initiated', 'pending', 'created', 'authenticated'].includes(recurringStatus) ||
    ['initiated', 'pending', 'created', 'authenticated'].includes(tokenStatus)
  ) {
    return 'pending';
  }
  // Fallback: if either field is confirmed-ish
  if (recurringStatus === 'confirmed' || tokenStatus === 'confirmed') return 'registered';
  return null;
}

/**
 * Create eNACH registration link (auth amount 0).
 * POST /subscription_registration/auth_links
 */
async function createRegistrationLink({
  customer,
  bankAccount,
  maxAmountPaise,
  receipt,
  expireBy,
  notes,
  authType,
  callbackUrl,
} = {}) {
  assertReady();
  // Razorpay auth_type is optional. Omit for all methods (netbanking/debitcard/aadhaar).
  const SINGLE_AUTH = new Set(['netbanking', 'debitcard', 'aadhaar']);
  const rawAuth = String(
    authType != null && String(authType).trim() !== ''
      ? authType
      : config.razorpayEnachAuthType || 'all'
  )
    .toLowerCase()
    .replace(/[\s_-]+/g, '');
  const auth =
    SINGLE_AUTH.has(rawAuth) && !['all', 'any', 'customer', 'hosted'].includes(rawAuth)
      ? rawAuth
      : null;
  const maxPaise = Math.max(100, Math.round(Number(maxAmountPaise) || 0));
  const expireAt = expireBy
    ? Math.floor(Number(expireBy))
    : Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60;

  const subscriptionRegistration = {
    method: 'emandate',
    expire_at: expireAt,
    max_amount: maxPaise,
    bank_account: {
      beneficiary_name: String(
        bankAccount?.beneficiaryName || bankAccount?.accountHolderName || customer?.name || 'Customer'
      )
        .replace(/[^A-Za-z\s.]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 120) || 'Customer',
      account_number: String(bankAccount?.accountNumber || '').replace(/\s+/g, ''),
      account_type: String(bankAccount?.accountType || 'savings')
        .toLowerCase()
        .includes('current')
        ? 'current'
        : 'savings',
      ifsc_code: String(bankAccount?.ifsc || bankAccount?.ifscCode || '')
        .trim()
        .toUpperCase(),
    },
  };
  if (auth) subscriptionRegistration.auth_type = auth;

  const body = {
    customer: {
      name: String(customer?.name || 'Customer').slice(0, 120),
      email: String(customer?.email || '').trim(),
      contact: String(customer?.contact || customer?.phone || '').replace(/\D/g, '').slice(-10),
    },
    type: 'link',
    amount: 0,
    currency: 'INR',
    description: String(customer?.description || 'eNACH mandate registration').slice(0, 255),
    subscription_registration: subscriptionRegistration,
    receipt: String(receipt || '').slice(0, 40),
    expire_by: expireAt,
    sms_notify: true,
    email_notify: true,
    notes: notes && typeof notes === 'object' ? notes : {},
  };

  // Registration links do not support callback_url for recurring auth; keep if provided for notes only.
  if (callbackUrl) {
    body.notes = { ...body.notes, callback_url: String(callbackUrl).slice(0, 255) };
  }

  return razorpayClient.request('POST', '/subscription_registration/auth_links', body);
}

async function fetchToken(tokenId, customerId = null) {
  assertReady();
  const id = String(tokenId || '').trim();
  if (!id) throw new Error('tokenId is required');
  const cid = String(customerId || '').trim();
  if (!cid) {
    const err = new Error('customerId is required to fetch a Razorpay token');
    err.statusCode = 400;
    throw err;
  }
  return razorpayClient.request(
    'GET',
    `/customers/${encodeURIComponent(cid)}/tokens/${encodeURIComponent(id)}`
  );
}

/**
 * Fetch token associated with a payment (after auth payment).
 * Razorpay exposes tokens under /customers/{customer_id}/tokens/{token_id}.
 */
async function fetchTokenByPayment(paymentId) {
  assertReady();
  const id = String(paymentId || '').trim();
  if (!id) throw new Error('paymentId is required');
  try {
    return await razorpayClient.request('GET', `/payments/${encodeURIComponent(id)}/token`);
  } catch (err) {
    const payment = await razorpayClient.request('GET', `/payments/${encodeURIComponent(id)}`);
    const tokenId = payment?.token_id || payment?.token?.id;
    const customerId = payment?.customer_id || null;
    if (tokenId && customerId) return fetchToken(tokenId, customerId);
    if (customerId) {
      const list = await fetchCustomerTokens(customerId);
      const items = Array.isArray(list?.items) ? list.items : Array.isArray(list) ? list : [];
      const match = (tokenId && items.find((t) => t?.id === tokenId)) || items[0] || null;
      if (match) return match;
    }
    throw err;
  }
}

async function fetchCustomerTokens(customerId) {
  assertReady();
  const id = String(customerId || '').trim();
  if (!id) throw new Error('customerId is required');
  return razorpayClient.request('GET', `/customers/${encodeURIComponent(id)}/tokens`);
}

async function createOrder({ amountPaise, receipt, notes, paymentCapture = 1 } = {}) {
  assertReady();
  const amount = Math.round(Number(amountPaise) || 0);
  if (amount <= 0) throw new Error('amountPaise must be a positive integer');
  return razorpayClient.request('POST', '/orders', {
    amount,
    currency: 'INR',
    receipt: String(receipt || '').slice(0, 40),
    payment_capture: paymentCapture ? 1 : 0,
    notes: notes && typeof notes === 'object' ? notes : {},
  });
}

/**
 * Charge a confirmed eNACH token (subsequent payment).
 * POST /payments/create/recurring
 */
async function createRecurringPayment({
  email,
  contact,
  amountPaise,
  orderId,
  customerId,
  tokenId,
  description,
  notes,
} = {}) {
  assertReady();
  const amount = Math.round(Number(amountPaise) || 0);
  if (amount <= 0) throw new Error('amountPaise must be a positive integer');
  if (!orderId || !customerId || !tokenId) {
    throw new Error('orderId, customerId and tokenId are required for recurring payment');
  }
  return razorpayClient.request('POST', '/payments/create/recurring', {
    email: String(email || '').trim(),
    contact: String(contact || '').replace(/\D/g, '').slice(-10),
    amount,
    currency: 'INR',
    order_id: orderId,
    customer_id: customerId,
    token: tokenId,
    recurring: '1',
    description: String(description || 'EMI auto-debit').slice(0, 255),
    notes: notes && typeof notes === 'object' ? notes : {},
  });
}

async function fetchPayment(paymentId) {
  assertReady();
  const id = String(paymentId || '').trim();
  if (!id) throw new Error('paymentId is required');
  return razorpayClient.request('GET', `/payments/${encodeURIComponent(id)}`);
}

module.exports = {
  assertReady,
  createRegistrationLink,
  fetchToken,
  fetchTokenByPayment,
  fetchCustomerTokens,
  createOrder,
  createRecurringPayment,
  fetchPayment,
  normalizeTokenStatus,
};
