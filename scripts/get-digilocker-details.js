#!/usr/bin/env node
/**
 * Fetch Digitap DigiLocker txn details (safe: no Aadhaar/PAN dump by default).
 *
 * Usage:
 *   node scripts/get-digilocker-details.js <transactionId>
 *   node scripts/get-digilocker-details.js --raw <transactionId>
 */
require('../config/dotenvConfig');
const digitapDigilockerService = require('../services/kyc/digitapDigilockerService');

async function main() {
  const args = process.argv.slice(2);
  const raw = args.includes('--raw');
  const txnId = args.find((a) => a && !a.startsWith('--'));
  if (!txnId) {
    console.error('Usage: node scripts/get-digilocker-details.js [--raw] <transactionId>');
    process.exit(1);
  }

  const details = await digitapDigilockerService.getDetails(txnId);
  const model = details.model || {};
  const summary = {
    transactionId: txnId,
    code: details.code,
    msg: details.msg,
    errorCode: details.errorCode,
    status: model.status || model.kycStatus || model.transactionStatus || null,
    hasDigilockerFiles: Array.isArray(model.digilockerFiles) && model.digilockerFiles.length > 0,
    fileCount: Array.isArray(model.digilockerFiles) ? model.digilockerFiles.length : 0,
  };
  console.log(JSON.stringify(raw ? details.raw || details : summary, null, 2));
}

main().catch((err) => {
  console.error(err.message || err);
  if (err.digitap) console.error(JSON.stringify(err.digitap));
  process.exit(1);
});
