/**
 * Razorpay Payment Gateway — orders, payment links, checkout signature verify.
 */
const config = require('../../config/dotenvConfig');
const razorpayClient = require('./razorpayClient');

function assertReady() {
  if (!config.razorpayPgEnabled) {
    const err = new Error('Razorpay payment gateway is disabled. Set RAZORPAY_PG_ENABLED=true.');
    err.statusCode = 503;
    throw err;
  }
  razorpayClient.assertKeysConfigured();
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
 * Create a payment link (admin / collection).
 * POST /payment_links
 */
async function createPaymentLink({
  amountPaise,
  description,
  customer,
  callbackUrl,
  notes,
  referenceId,
  expireBy,
} = {}) {
  assertReady();
  const amount = Math.round(Number(amountPaise) || 0);
  if (amount <= 0) throw new Error('amountPaise must be a positive integer');

  const body = {
    amount,
    currency: 'INR',
    accept_partial: false,
    description: String(description || 'Loan repayment').slice(0, 255),
    reference_id: String(referenceId || '').slice(0, 40) || undefined,
    customer: {
      name: String(customer?.name || 'Customer').slice(0, 120),
      email: String(customer?.email || '').trim() || undefined,
      contact: String(customer?.contact || customer?.phone || '')
        .replace(/\D/g, '')
        .slice(-10),
    },
    notify: { sms: true, email: Boolean(customer?.email) },
    reminder_enable: true,
    notes: notes && typeof notes === 'object' ? notes : {},
  };

  if (callbackUrl) {
    body.callback_url = String(callbackUrl);
    body.callback_method = 'get';
  }
  if (expireBy) body.expire_by = Math.floor(Number(expireBy));

  return razorpayClient.request('POST', '/payment_links', body);
}

function verifyCheckoutSignature(orderId, paymentId, signature) {
  return razorpayClient.verifyPaymentSignature(orderId, paymentId, signature);
}

async function fetchPayment(paymentId) {
  assertReady();
  return razorpayClient.request('GET', `/payments/${encodeURIComponent(String(paymentId).trim())}`);
}

async function fetchOrder(orderId) {
  assertReady();
  return razorpayClient.request('GET', `/orders/${encodeURIComponent(String(orderId).trim())}`);
}

async function fetchPaymentLink(paymentLinkId) {
  assertReady();
  return razorpayClient.request(
    'GET',
    `/payment_links/${encodeURIComponent(String(paymentLinkId).trim())}`
  );
}

module.exports = {
  assertReady,
  createOrder,
  createPaymentLink,
  verifyCheckoutSignature,
  fetchPayment,
  fetchOrder,
  fetchPaymentLink,
};
