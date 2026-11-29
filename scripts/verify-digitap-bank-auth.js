#!/usr/bin/env node
/**
 * Quick Bank Data auth check — calls /bank-data/institutions (lighter than generateurl).
 * Usage: node scripts/verify-digitap-bank-auth.js
 */
require('dotenv').config();
const { getAaLiveDiagnostics, resolveBankAuthUsername } = require('../services/digitap/digitapAaMode');
const digitapBankDataService = require('../services/account-aggregator/digitapBankDataService');
const config = require('../config/dotenvConfig');

function mask(u) {
  const s = String(u || '');
  return s.length > 4 ? `${s.slice(0, 2)}***${s.slice(-2)}` : s ? '(set)' : '(missing)';
}

async function main() {
  const diag = getAaLiveDiagnostics();
  console.log('\n=== Digitap Bank Data auth verify ===\n');
  console.log('live:         ', diag.live);
  console.log('authMode:     ', diag.bankAuthMode);
  console.log('basicUser:    ', mask(resolveBankAuthUsername()));
  console.log('bankClientName:', config.digitapBankClientName ? mask(config.digitapBankClientName) : '(not set)');
  console.log('clientId:     ', config.digitapClientId ? mask(config.digitapClientId) : '(missing)');

  if (!diag.live) {
    diag.reasons.forEach((r) => console.log(' -', r));
    process.exit(1);
  }

  try {
    const result = await digitapBankDataService.listInstitutions();
    console.log('\ninstitutions http:', result.httpStatus);
    const ok = result.httpStatus < 400;
    console.log(ok ? 'Auth OK — institutions API responded' : 'Auth FAILED — check DIGITAP_BANK_CLIENT_NAME with Digitap');
    if (!ok) {
      const msg = result.data?.msg || result.data?.message || '';
      if (msg) console.log('msg:', msg);
    }
    process.exit(ok ? 0 : 1);
  } catch (err) {
    console.error('\ninstitutions call failed:', err.message);
    if (/020|Client Name/i.test(err.message)) {
      console.error('\n→ Set DIGITAP_BANK_CLIENT_NAME to the exact string Digitap gave (may differ from CLIENT_ID).');
    }
    process.exit(1);
  }
}

main();
