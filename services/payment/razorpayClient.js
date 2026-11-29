/**
 * Minimal Razorpay REST client (Basic auth + HMAC signature helpers).
 * Secrets come only from config / env — never hardcode.
 */
const crypto = require('crypto');
const axios = require('axios');
const config = require('../../config/dotenvConfig');

function assertKeysConfigured() {
  if (!config.razorpayKeyId || !config.razorpayKeySecret) {
    const err = new Error('Razorpay is not configured. Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET.');
    err.statusCode = 503;
    throw err;
  }
}

function baseUrl() {
  return String(config.razorpayBaseUrl || 'https://api.razorpay.com/v1').replace(/\/$/, '');
}

function authHeader() {
  assertKeysConfigured();
  const token = Buffer.from(`${config.razorpayKeyId}:${config.razorpayKeySecret}`).toString('base64');
  return `Basic ${token}`;
}

/**
 * @param {'GET'|'POST'|'PUT'|'PATCH'|'DELETE'} method
 * @param {string} path - Absolute path under base URL, e.g. `/orders`
 * @param {object|null} [body]
 * @returns {Promise<object>}
 */
async function request(method, path, body = null) {
  assertKeysConfigured();
  const url = `${baseUrl()}${path.startsWith('/') ? path : `/${path}`}`;
  try {
    const response = await axios({
      method,
      url,
      data: body == null ? undefined : body,
      headers: {
        Authorization: authHeader(),
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      timeout: 45000,
      validateStatus: () => true,
    });
    if (response.status >= 400) {
      const detail =
        response.data?.error?.description ||
        response.data?.error?.reason ||
        response.data?.message ||
        `Razorpay HTTP ${response.status}`;
      const err = new Error(detail);
      err.statusCode = response.status >= 500 ? 502 : response.status;
      err.razorpay = response.data;
      throw err;
    }
    return response.data;
  } catch (err) {
    if (err.razorpay || err.statusCode) throw err;
    console.error(`[RazorpayClient] ${method} ${path}:`, err.message);
    throw err;
  }
}

/**
 * Verify Razorpay webhook signature (HMAC-SHA256 of raw body).
 * @param {Buffer|string} rawBody
 * @param {string} signature - X-Razorpay-Signature
 * @returns {boolean}
 */
function verifyWebhookSignature(rawBody, signature) {
  const secret = String(config.razorpayWebhookSecret || '').trim();
  if (!secret || !signature) return false;
  const body = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody || ''), 'utf8');
  const expected = crypto.createHmac('sha256', secret).update(body).digest('hex');
  const actual = String(signature).trim();
  try {
    const a = Buffer.from(actual);
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

/**
 * Verify Checkout payment signature: HMAC-SHA256(orderId|paymentId, key_secret).
 * @param {string} orderId
 * @param {string} paymentId
 * @param {string} signature
 * @returns {boolean}
 */
function verifyPaymentSignature(orderId, paymentId, signature) {
  if (!config.razorpayKeySecret || !orderId || !paymentId || !signature) return false;
  const payload = `${orderId}|${paymentId}`;
  const expected = crypto
    .createHmac('sha256', config.razorpayKeySecret)
    .update(payload)
    .digest('hex');
  const actual = String(signature).trim();
  try {
    const a = Buffer.from(actual);
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

module.exports = {
  assertKeysConfigured,
  request,
  verifyWebhookSignature,
  verifyPaymentSignature,
  baseUrl,
};
