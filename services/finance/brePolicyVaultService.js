const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const config = require('../../config/dotenvConfig');

const VAULT_PURPOSE = 'bre_policy_vault';
const TOKEN_HEADER = 'x-bre-policy-vault';

function isVaultEnabled() {
  return Boolean(config.brePolicyVaultPassword && String(config.brePolicyVaultPassword).length > 0);
}

function verifyPassword(password) {
  if (!isVaultEnabled()) return true;
  if (!password) return false;
  const a = crypto.createHash('sha256').update(String(password)).digest();
  const b = crypto.createHash('sha256').update(String(config.brePolicyVaultPassword)).digest();
  return crypto.timingSafeEqual(a, b);
}

function issueVaultToken(adminId) {
  if (!config.jwtSecret) {
    throw new Error('JWT_SECRET is required for BRE policy vault');
  }
  return jwt.sign(
    { purpose: VAULT_PURPOSE, adminId },
    config.jwtSecret,
    { expiresIn: config.brePolicyVaultTokenTtl }
  );
}

function verifyVaultToken(token, adminId = null) {
  if (!isVaultEnabled()) return { valid: true, skipped: true };
  if (!token) return { valid: false };

  try {
    const payload = jwt.verify(token, config.jwtSecret);
    if (payload.purpose !== VAULT_PURPOSE) return { valid: false };
    if (adminId && Number(payload.adminId) !== Number(adminId)) return { valid: false };
    return { valid: true, adminId: payload.adminId };
  } catch {
    return { valid: false };
  }
}

function extractTokenFromRequest(req) {
  const header = req.headers[TOKEN_HEADER] || req.headers[TOKEN_HEADER.toUpperCase()];
  if (header) return String(header).trim();
  if (req.body?.vault_token) return String(req.body.vault_token).trim();
  return null;
}

module.exports = {
  TOKEN_HEADER,
  isVaultEnabled,
  verifyPassword,
  issueVaultToken,
  verifyVaultToken,
  extractTokenFromRequest,
};
