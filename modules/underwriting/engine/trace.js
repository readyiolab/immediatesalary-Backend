const { maskPAN, maskAadhaar, maskMobile } = require('../../../utils/common/helpers');

const SENSITIVE_KEYS = /pan|aadhaar|aadhar|mobile|phone|email|account|narration|name|identifier|raw_|payload|dob|address/i;
const PAN_RE = /\b[A-Z]{5}[0-9]{4}[A-Z]\b/g;
const AADHAAR_RE = /\b\d{4}\s?\d{4}\s?\d{4}\b/g;
const MOBILE_RE = /\b[6-9]\d{9}\b/g;

function maskString(value) {
  return String(value)
    .replace(PAN_RE, (match) => maskPAN(match))
    .replace(AADHAAR_RE, (match) => maskAadhaar(match.replace(/\s/g, '')))
    .replace(MOBILE_RE, (match) => maskMobile(match));
}

function maskValue(value, key) {
  if (value == null) return value;
  if (typeof value === 'string') {
    if (key && SENSITIVE_KEYS.test(key)) return '[masked]';
    return maskString(value);
  }
  if (Array.isArray(value)) return value.map((item) => maskValue(item, key));
  if (typeof value === 'object') return maskObject(value);
  return value;
}

function maskObject(input) {
  if (input == null || typeof input !== 'object') return input;
  if (Array.isArray(input)) return input.map((item) => maskValue(item));
  const out = {};
  for (const [key, value] of Object.entries(input)) {
    if (SENSITIVE_KEYS.test(key)) {
      out[key] = '[masked]';
    } else {
      out[key] = maskValue(value, key);
    }
  }
  return out;
}

function stageTrace(stage, detail) {
  return { stage, ...maskObject(detail) };
}

module.exports = { maskObject, stageTrace };
