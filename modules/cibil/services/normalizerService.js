const moment = require('moment');

/**
 * Normalize raw LOS strings for CIBIL canonical fields.
 * Never collapse empty positions — callers keep empty string distinct from "0".
 */

function stripHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/?[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"');
}

function sanitizeField(value) {
  if (value === null || value === undefined) return '';
  const s = stripHtml(value)
    .replace(/\|/g, ' ')
    .replace(/\r?\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (s === 'undefined' || s === 'null') return '';
  return s;
}

function formatDateDdmmyyyy(date) {
  if (!date && date !== 0) return '';
  if (date instanceof Date) {
    const m = moment(date);
    return m.isValid() ? m.format('DDMMYYYY') : '';
  }
  const raw = String(date).trim();
  if (!raw) return '';
  if (/^\d{8}$/.test(raw)) {
    const m = moment(raw, 'DDMMYYYY', true);
    return m.isValid() ? raw : '';
  }
  const m = moment(raw, ['YYYY-MM-DD', 'DD/MM/YYYY', 'YYYY/MM/DD', 'DD-MM-YYYY'], true);
  return m.isValid() ? m.format('DDMMYYYY') : '';
}

function normalizeName(name) {
  return sanitizeField(name).toUpperCase();
}

function normalizePan(pan) {
  const p = sanitizeField(pan).toUpperCase().replace(/\s+/g, '');
  return p;
}

function isValidPan(pan) {
  return /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(normalizePan(pan));
}

function normalizeMobile(mobile) {
  if (mobile === null || mobile === undefined || mobile === '') return '';
  const digits = String(mobile).replace(/\D/g, '');
  if (digits.length >= 10) return digits.slice(-10);
  return digits;
}

function normalizeEmail(email) {
  const e = sanitizeField(email).toLowerCase();
  if (!e) return '';
  return e;
}

function isValidEmail(email) {
  if (!email) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function normalizePincode(pin) {
  const digits = String(pin || '').replace(/\D/g, '');
  return digits.slice(0, 6);
}

function isValidPincode(pin) {
  return /^[1-9][0-9]{5}$/.test(normalizePincode(pin));
}

function toAmountInt(value) {
  if (value === null || value === undefined || value === '') return '';
  const n = Number(value);
  if (!Number.isFinite(n)) return '';
  return String(Math.round(n));
}

function padDpd(days) {
  if (days === null || days === undefined || days === '') return '';
  const n = Math.max(0, Math.round(Number(days) || 0));
  return String(n).padStart(3, '0');
}

/** Mask helpers for UI/logs */
function maskPan(pan) {
  const p = normalizePan(pan);
  if (p.length < 5) return p ? 'XXXXX' : '';
  return `XXXXX${p.slice(-5)}`;
}

function maskMobile(mobile) {
  const m = normalizeMobile(mobile);
  if (m.length < 4) return m ? '******' : '';
  return `${'*'.repeat(Math.max(0, m.length - 4))}${m.slice(-4)}`;
}

function maskAccount(acct) {
  const a = sanitizeField(acct);
  if (a.length <= 4) return a ? '****' : '';
  return `${'*'.repeat(a.length - 4)}${a.slice(-4)}`;
}

module.exports = {
  stripHtml,
  sanitizeField,
  formatDateDdmmyyyy,
  normalizeName,
  normalizePan,
  isValidPan,
  normalizeMobile,
  normalizeEmail,
  isValidEmail,
  normalizePincode,
  isValidPincode,
  toAmountInt,
  padDpd,
  maskPan,
  maskMobile,
  maskAccount,
};
