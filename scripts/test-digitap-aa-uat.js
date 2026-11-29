/**
 * Digitap Account Aggregator UAT smoke test (Bank Data UI).
 *
 * Usage (from fintech-backend):
 *   node scripts/test-digitap-aa-uat.js --mobile 98xxxxxxxx
 *   node scripts/test-digitap-aa-uat.js --status <request_id>
 *   node scripts/test-digitap-aa-uat.js --report <txn_id>
 *
 * Requires .env:
 *   DIGITAP_BASE_URL=https://svc.digitap.ai (prod) or https://svcdemo.digitap.work (UAT)
 *   DIGITAP_BANK_DATA_LIVE_ENABLED=true
 *   Header auth: DIGITAP_CLIENT_ID + DIGITAP_CLIENT_SECRET (optional DIGITAP_BANK_CLIENT_NAME)
 *   Signature auth: DIGITAP_BANK_CLIENT_NAME + DIGITAP_BANK_PUBLIC_KEY_BASE64
 *   DIGITAP_AA_VENDOR=dashboard-aa-preprod   # SAAFE UAT only
 *   DIGITAP_CALLBACK_URL=https://<public>/api/v1/credit-decision/aa/webhook
 */
const config = require('../config/dotenvConfig');
const { getAaLiveDiagnostics } = require('../services/digitap/digitapAaMode');
const digitapBankDataService = require('../services/account-aggregator/digitapBankDataService');

function arg(name, fallback = null) {
  const i = process.argv.indexOf(name);
  if (i === -1) return fallback;
  return process.argv[i + 1] || true;
}

function maskMobile(m) {
  const d = String(m || '').replace(/\D/g, '');
  if (d.length < 4) return '****';
  return `******${d.slice(-4)}`;
}

function printConfig() {
  const diag = getAaLiveDiagnostics();
  console.log('Digitap AA UAT config');
  console.log('  baseUrl     :', config.digitapBaseUrl);
  console.log('  live        :', diag.live);
  console.log('  authMode    :', diag.bankAuthMode);
  console.log('  clientName  :', config.digitapBankClientName || '(n/a — header auth)');
  console.log('  publicKey   :', config.digitapBankPublicKeyBase64 ? 'set' : '(n/a — header auth)');
  console.log('  clientId    :', config.digitapClientId ? 'set' : '(missing)');
  console.log('  aaVendor    :', config.digitapAaVendor || '(Digitap default)');
  console.log('  multiAa     :', config.digitapMultiAa);
  console.log('  callback    :', config.digitapCallbackUrl);
  console.log('  consentTemplate:', config.digitapAaConsentTemplateId || '(omitted)');
}

async function runGenerate(mobile) {
  const clientRefNum = `AA-UAT-${Date.now()}`.slice(0, 50);
  const payload = digitapBankDataService.buildGeneratePayload({
    clientRefNum,
    mobile,
    aaVendor: config.digitapAaVendor,
  });
  console.log(`\nPayload keys: ${Object.keys(payload).join(', ')}`);
  console.log(`Calling generateurl destination=accountaggregator mobile=${maskMobile(mobile)} ref=${clientRefNum}`);
  const result = await digitapBankDataService.generateUrl({
    clientRefNum,
    mobile,
    aaVendor: config.digitapAaVendor,
  });
  console.log('\nGenerate URL success');
  console.log('  request_id :', result.requestId);
  console.log('  hostedUrl  :', result.hostedUrl);
  console.log('\nOpen the hosted URL in a browser, complete SAAFE / AA consent, then run:');
  console.log(`  node scripts/test-digitap-aa-uat.js --status ${result.requestId}`);
}

async function runStatus(requestId) {
  console.log(`\nCalling statuscheck request_id=${requestId}`);
  const result = await digitapBankDataService.statusCheck(requestId);
  const mapped = digitapBankDataService.mapTxnStatusToConsent(result.txnStatus);
  console.log('  apiSuccess :', result.success);
  console.log('  localStatus:', mapped.localStatus);
  console.log('  code       :', mapped.providerCode);
  console.log('  txnId      :', mapped.txnId);
  console.log('  terminal   :', mapped.terminal);
  const codes = (result.txnStatus || []).map((t) => `${t.code}/${t.status}`).join(', ');
  console.log('  txn_status :', codes || '(empty)');
  if (mapped.txnId && mapped.localStatus === 'granted') {
    console.log('\nReport is ready. Retrieve with:');
    console.log(`  node scripts/test-digitap-aa-uat.js --report ${mapped.txnId}`);
  }
}

async function runReport(txnId) {
  console.log(`\nCalling retrievereport txn_id=${txnId} (json/${config.digitapBankReportSubtype})`);
  const result = await digitapBankDataService.retrieveReport(txnId);
  const report = result.report || {};
  const keys = Object.keys(report).slice(0, 20);
  console.log('  httpStatus :', result.httpStatus);
  console.log('  top-level keys:', keys.join(', ') || '(none)');
  console.log('  (raw statement data not printed)');
}

async function main() {
  printConfig();

  const mobile = arg('--mobile');
  const statusId = arg('--status');
  const reportId = arg('--report');

  const diag = getAaLiveDiagnostics();
  if (!diag.live) {
    console.error('\nAA is not live. Fix .env and run node scripts/check-aa-config.js');
    if (diag.reasons.length) diag.reasons.forEach((r) => console.error('  -', r));
    process.exit(1);
  }

  if (statusId && statusId !== true) {
    await runStatus(statusId);
    return;
  }
  if (reportId && reportId !== true) {
    await runReport(reportId);
    return;
  }
  if (mobile && mobile !== true) {
    await runGenerate(mobile);
    return;
  }

  console.error('\nUsage:');
  console.error('  node scripts/test-digitap-aa-uat.js --mobile 98xxxxxxxx');
  console.error('  node scripts/test-digitap-aa-uat.js --status <request_id>');
  console.error('  node scripts/test-digitap-aa-uat.js --report <txn_id>');
  process.exit(1);
}

main().catch((err) => {
  console.error('\nAA UAT failed:', err.code || '', err.message);
  if (err.httpStatus) console.error('  httpStatus:', err.httpStatus);
  process.exit(1);
});
