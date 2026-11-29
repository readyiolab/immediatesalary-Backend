'use strict';

const MOBILE_RE = /^(?:paytm-|gpay-|ptm-)?([6-9]\d{9})(?:-\d)?(?:@|$)/i;
/** 4-letter bank/IFSC prefix (KKBK, YESB) or full IFSC — not a UPI handle. */
const BANK_CODE_RE = /^[A-Z]{4}(?:0[A-Z0-9]{3,})?$/i;

function isBankCodeToken(vpa) {
  if (!vpa || vpa.includes('@')) return false;
  if (BANK_CODE_RE.test(vpa)) return true;
  // Very short letter-only tokens (≤4) are bank codes / noise, not VPAs
  if (vpa.length <= 4 && /^[A-Za-z]+$/.test(vpa)) return true;
  return false;
}

function classifyVpa(raw) {
  const vpa = (raw || '').trim();
  if (!vpa) return { payee_vpa: '', vpa_type: 'NONE', payee_mobile: '', vpa_handle: '' };
  if (isBankCodeToken(vpa)) {
    return { payee_vpa: '', vpa_type: 'NONE', payee_mobile: '', vpa_handle: '' };
  }
  const handle = vpa.includes('@') ? vpa.split('@').pop().toLowerCase() : '';
  const m = vpa.match(MOBILE_RE);
  if (m) return { payee_vpa: vpa, vpa_type: 'MOBILE_BASED', payee_mobile: m[1], vpa_handle: handle };
  if (/^XX/i.test(vpa)) return { payee_vpa: vpa, vpa_type: 'MASKED', payee_mobile: '', vpa_handle: handle };
  return { payee_vpa: vpa, vpa_type: 'BUSINESS_HANDLE', payee_mobile: '', vpa_handle: handle };
}

module.exports = { classifyVpa, isBankCodeToken };
