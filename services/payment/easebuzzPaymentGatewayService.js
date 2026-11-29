const crypto = require('crypto');
const axios = require('axios');
const config = require('../../config/dotenvConfig');

const sha512 = (value) => crypto.createHash('sha512').update(String(value)).digest('hex');
const gatewayBaseUrl = () => (config.easebuzzPaymentBaseUrl || (config.nodeEnv === 'production'
  ? 'https://pay.easebuzz.in'
  : 'https://testpay.easebuzz.in')).replace(/\/$/, '');

function assertReady() {
  if (!config.easebuzzMerchantKey || !config.easebuzzSalt) {
    throw new Error('Easebuzz merchant key and salt are required.');
  }
}

function createInitiateHash(params) {
  const udf = Array.from({ length: 10 }, (_, i) => params[`udf${i + 1}`] || '');
  return sha512([
    params.key, params.txnid, params.amount, params.productinfo,
    params.firstname, params.email, ...udf, config.easebuzzSalt,
  ].join('|'));
}

async function initiatePayment(fields) {
  assertReady();
  const params = {
    key: config.easebuzzMerchantKey,
    txnid: fields.txnid,
    amount: Number(fields.amount).toFixed(2),
    productinfo: fields.productinfo,
    firstname: fields.firstname,
    phone: fields.phone,
    email: fields.email,
    surl: fields.surl,
    furl: fields.furl,
    udf1: fields.udf1 || '',
    udf2: fields.udf2 || '',
    udf3: fields.udf3 || '',
    udf4: '', udf5: '', udf6: '', udf7: '', udf8: '', udf9: '', udf10: '',
  };
  params.hash = createInitiateHash(params);
  const body = new URLSearchParams(params);
  const response = await axios.post(`${gatewayBaseUrl()}/payment/initiateLink`, body.toString(), {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    timeout: 20000,
  });
  const payload = response.data || {};
  if (Number(payload.status) !== 1 || !payload.data) {
    throw new Error(payload.message || payload.error_desc || 'Easebuzz could not create the checkout.');
  }
  const accessKey = typeof payload.data === 'string' ? payload.data : payload.data.access_key;
  if (!accessKey) throw new Error('Easebuzz did not return a checkout access key.');
  return { accessKey, paymentUrl: `${gatewayBaseUrl()}/pay/${encodeURIComponent(accessKey)}`, payload };
}

async function retrieveTransaction(txnid) {
  assertReady();
  const params = {
    key: config.easebuzzMerchantKey,
    txnid,
    hash: sha512(`${config.easebuzzMerchantKey}|${txnid}|${config.easebuzzSalt}`),
  };
  const response = await axios.post('https://dashboard.easebuzz.in/transaction/v2.1/retrieve', new URLSearchParams(params).toString(), {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    timeout: 20000,
  });
  return response.data;
}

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

module.exports = { initiatePayment, retrieveTransaction, verifyResponseHash };
