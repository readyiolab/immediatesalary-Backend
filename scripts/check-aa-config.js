#!/usr/bin/env node
/**
 * Print Digitap Account Aggregator (Bank Data) live/diagnostic status.
 * Run on the server after editing .env:
 *   node scripts/check-aa-config.js
 */
require('dotenv').config();
const { getAaLiveDiagnostics, resolveBankAuthUsername } = require('../services/digitap/digitapAaMode');
const { resolveConsentTemplateId } = require('../services/account-aggregator/digitapBankDataService');
const config = require('../config/dotenvConfig');

const diag = getAaLiveDiagnostics();
const templateId = resolveConsentTemplateId();

console.log('\n=== Digitap Account Aggregator config ===\n');
console.log('AA live:              ', diag.live ? 'YES' : 'NO');
console.log('Auth mode:            ', diag.bankAuthMode);
console.log('AA_MOCK_MODE:         ', diag.mockMode);
console.log('BANK_DATA_LIVE:       ', diag.bankDataLiveEnabled);
if (diag.bankAuthMode === 'header') {
  console.log('Basic auth:           ', 'CLIENT_ID + CLIENT_SECRET (same as CRIF)');
  console.log('CLIENT_ID set:        ', Boolean(config.digitapClientId));
  console.log('CLIENT_SECRET set:    ', Boolean(config.digitapClientSecret));
} else if (diag.bankAuthMode === 'signature_secret') {
  const user = resolveBankAuthUsername();
  const masked =
    user.length > 4 ? `${user.slice(0, 2)}***${user.slice(-2)}` : user ? '(set)' : '(missing)';
  console.log('Secret-sign user:     ', masked);
  console.log('CLIENT_SECRET set:    ', Boolean(config.digitapClientSecret));
} else {
  console.log('BANK_CLIENT_NAME set: ', Boolean(config.digitapBankClientName));
  console.log('BANK_PUBLIC_KEY set:  ', Boolean(config.digitapBankPublicKeyBase64));
}
console.log('consent template_id:  ', templateId || '(omitted — Digitap generateurl sample)');
console.log('multi_aa:             ', config.digitapMultiAa ? '1 (on)' : 'off');
console.log('institution_id:       ', config.digitapAaInstitutionId || '(omitted — customer picks bank)');
console.log('CALLBACK_URL:         ', config.digitapCallbackUrl || '(default)');
console.log('RETURN_URL:           ', config.digitapReturnUrl || '(default)');

if (diag.reasons.length) {
  console.log('\nIssues (fix before AA will start on credit check):');
  diag.reasons.forEach((r) => console.log('  -', r));
} else {
  console.log('\nNo blocking issues detected.');
}

if (diag.live) {
  console.log('\nNext steps:');
  console.log('  1. pm2 restart fintech-api --update-env');
  console.log('  2. pm2 restart fintech-workers --update-env');
  console.log('  3. Run credit check in admin — expect AWAITING_AA_CONSENT + hostedUrl');
  console.log('  4. node scripts/test-digitap-aa-uat.js --mobile 98xxxxxxxx');
  console.log('  5. If Error 020: node scripts/probe-digitap-aa-auth.js --mobile 98xxxxxxxx');
} else {
  console.log('\nUntil AA is live, credit check runs CRIF-only (no bank consent link).');
}

console.log('');
process.exit(diag.live ? 0 : 1);
