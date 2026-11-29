const { encryptPayload, decryptPayload } = require('../utils/auth/payloadEncryption');
const { nodeEnv } = require('../config/dotenvConfig');

const WIRE_ENCRYPT_SKIP = [
  '/health',
  '/webhook',
  '/callback',
  '/digilocker/callback',
  '/digitap/enach',
];

/** High-traffic read-only GETs — HTTPS is sufficient; skip sync AES on large list payloads */
const WIRE_ENCRYPT_GET_SKIP_PREFIXES = [
  '/api/v1/admin/applications',
  '/api/v1/admin/dashboard',
  '/api/v1/admin/profile',
  '/api/v1/auth/me',
  '/api/v1/loan/dashboard/status',
  '/api/v1/credit-decision',
  '/api/v1/bre',
  '/api/v1/utility/pincode',
  '/api/v1/utility/ifsc',
];

function wantsWireEncryption() {
  return false;
}

function payloadDecryption(req, res, next) {
  return next();
}

function payloadEncryptionResponse(req, res, next) {
  return next();
}

module.exports = {
  payloadDecryption,
  payloadEncryptionResponse,
  wantsWireEncryption,
};

