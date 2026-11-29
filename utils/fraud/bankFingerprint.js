/**
 * Canonical bank account fingerprint for cross-customer linkage and mandate drift checks.
 * Normalize IFSC + account digits; never log raw account in callers.
 */

const crypto = require('crypto');

function normalizeIfsc(ifsc) {
  return String(ifsc || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

function normalizeAccountNumber(accountNumber) {
  return String(accountNumber || '')
    .trim()
    .replace(/\s+/g, '')
    .replace(/\D/g, '');
}

/**
 * @param {{ account_number?: string, accountNumber?: string, ifsc_code?: string, ifsc?: string, ifscCode?: string }} bank
 * @returns {string|null} sha256 hex or null if incomplete
 */
function bankFingerprint(bank = {}) {
  const account = normalizeAccountNumber(bank.account_number || bank.accountNumber);
  const ifsc = normalizeIfsc(bank.ifsc_code || bank.ifsc || bank.ifscCode);
  if (!account || account.length < 9 || !ifsc || ifsc.length < 11) return null;
  return crypto.createHash('sha256').update(`${ifsc}|${account}`).digest('hex');
}

function fingerprintsMatch(a, b) {
  if (!a || !b) return false;
  return String(a) === String(b);
}

module.exports = {
  normalizeIfsc,
  normalizeAccountNumber,
  bankFingerprint,
  fingerprintsMatch,
};
