#!/usr/bin/env node
/**
 * Probe Digitap Bank Data generateurl auth variants (diagnose Error 020).
 *
 * Usage:
 *   node scripts/probe-digitap-aa-auth.js --mobile 98xxxxxxxx
 */
require('dotenv').config();
const crypto = require('crypto');
const axios = require('axios');
const config = require('../config/dotenvConfig');
const {
  buildGeneratePayload,
  summarizeGeneratePayload,
  extractGenerateUrlTraceIds,
} = require('../services/account-aggregator/digitapBankDataService');
const {
  bankBasicAuthHeader,
  basicAuthHeader,
  canonicalPayloadJson,
  sha256Hex,
} = require('../services/digitap/digitapClient');
const { resolveBankAuthUsername } = require('../services/digitap/digitapAaMode');

function arg(name) {
  const i = process.argv.indexOf(name);
  return i === -1 ? null : process.argv[i + 1];
}

function maskUser(u) {
  const s = String(u || '');
  if (s.length <= 4) return s ? '(set)' : '(missing)';
  return `${s.slice(0, 2)}***${s.slice(-2)}`;
}

function signSecret(payload, algorithm) {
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
  return { payload, signature };
}

async function tryCall(label, { url, headers, body }) {
  try {
    const res = await axios.post(url, body, {
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...headers },
      validateStatus: () => true,
      timeout: 30000,
    });
    const data = res.data || {};
    const msg = data.msg || data.message || '';
    const ok =
      res.status < 400 &&
      String(data.status || '').toLowerCase() !== 'error' &&
      (data.model?.request_id || data.request_id);
    console.log(
      `${ok ? '✓' : '✗'} ${label}`,
      `http=${res.status}`,
      data.code ? `code=${data.code}` : '',
      msg ? `msg=${String(msg).slice(0, 120)}` : ''
    );
    if (ok) {
      const model = data.model || data;
      console.log(`   → request_id=${model.request_id || data.request_id}`);
      console.log(`   → url=${model.url || model.hosted_url || data.url || '(see response)'}`);
    } else {
      const flatBody = body?.payload || body;
      const trace = extractGenerateUrlTraceIds(data, flatBody);
      console.log(
        `   → trace client_ref_num=${trace.clientRefNum || flatBody?.client_ref_num || '(unknown)'}`,
        `txn_id=${trace.txnId || '(none)'}`,
        `request_id=${trace.requestId || '(none)'}`
      );
      const safeKeys = Object.keys(data).filter((k) => !/secret|password|token/i.test(k));
      console.log(`   → response keys: ${safeKeys.join(', ') || '(empty)'}`);
    }
    return { ok, status: res.status, data };
  } catch (err) {
    console.log(`✗ ${label} network=${err.message}`);
    return { ok: false, error: err.message };
  }
}

async function main() {
  const mobile = arg('--mobile');
  if (!mobile) {
    console.error('Usage: node scripts/probe-digitap-aa-auth.js --mobile 98xxxxxxxx');
    process.exit(1);
  }

  const clientId = config.digitapClientId;
  const clientSecret = config.digitapClientSecret;
  const bankClientName = config.digitapBankClientName;
  const authUser = resolveBankAuthUsername();

  console.log('\n=== Digitap AA auth probe ===\n');
  console.log('baseUrl      :', config.digitapBaseUrl);
  console.log('clientId     :', clientId ? maskUser(clientId) : '(missing)');
  console.log('bankClientName:', bankClientName ? maskUser(bankClientName) : '(not set)');
  console.log('basicAuthUser:', maskUser(authUser));
  console.log('secret       :', clientSecret ? '(set)' : '(missing)');
  console.log('');

  if (!clientId || !clientSecret) {
    console.error('Set DIGITAP_CLIENT_ID and DIGITAP_CLIENT_SECRET in .env');
    process.exit(1);
  }

  const basePayload = buildGeneratePayload({
    clientRefNum: `AA-PROBE-${Date.now()}`.slice(0, 50),
    mobile,
    callbackUrl: config.digitapCallbackUrl,
    returnUrl: config.digitapReturnUrl,
  });
  console.log('Payload summary:', JSON.stringify(summarizeGeneratePayload(basePayload)));
  console.log('');

  const url = `${config.digitapBaseUrl.replace(/\/$/, '')}/bank-data/generateurl`;

  const variants = [
    {
      label: 'header: Basic(client_id:secret), flat body',
      headers: { Authorization: basicAuthHeader() },
      body: basePayload,
    },
    {
      label: 'header: Basic(bank_client_name:secret), flat body',
      skip: !bankClientName,
      headers: {
        Authorization: `Basic ${Buffer.from(`${bankClientName}:${clientSecret}`, 'utf8').toString('base64')}`,
      },
      body: basePayload,
    },
    {
      label: 'header: Basic + client_name HTTP header',
      headers: { Authorization: bankBasicAuthHeader(), client_name: authUser },
      body: basePayload,
    },
    {
      label: 'secret_sign: hmac(sha256(json)), client_name header',
      headers: { client_name: authUser },
      body: signSecret(basePayload, 'hmac_sha256_hash'),
    },
    {
      label: 'secret_sign: hmac(json), client_name header',
      headers: { client_name: authUser },
      body: signSecret(basePayload, 'hmac_sha256_json'),
    },
    {
      label: 'secret_sign: hmac(sha256) + Basic auth',
      headers: { Authorization: bankBasicAuthHeader(), client_name: authUser },
      body: signSecret(basePayload, 'hmac_sha256_hash'),
    },
  ];

  let anyOk = false;
  for (const v of variants) {
    if (v.skip) {
      console.log(`- skip ${v.label} (DIGITAP_BANK_CLIENT_NAME not set)`);
      continue;
    }
    const result = await tryCall(v.label, { url, headers: v.headers, body: v.body });
    anyOk = anyOk || result.ok;
  }

  console.log('\n--- Next steps ---');
  if (!anyOk) {
    console.log('All variants returned Error 020 or similar.');
    console.log('1. Share client_ref_num and txn_id (if any) with Digitap (Ticket #14557).');
    console.log('2. Confirm payload matches Digitap generateurl cURL (ONETIME / DEPOSIT / date range).');
    console.log('3. Remove duplicate keys from .env (keep one DIGITAP_CALLBACK_URL / RETURN_URL each).');
  } else {
    console.log('Use the winning variant auth mode in DIGITAP_BANK_AUTH_MODE / env.');
  }
  console.log('');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
