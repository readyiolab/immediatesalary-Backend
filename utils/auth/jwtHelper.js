const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const speakeasy = require('speakeasy');
const QRCode = require('qrcode');
const { jwtSecret, jwtExpiresIn, jwtRefreshSecret, jwtRefreshExpiresIn } = require('../../config/dotenvConfig');

// Validate JWT secrets
if (!jwtSecret) {
  throw new Error('JWT_SECRET is required. Please set it in your .env file or environment variables.');
}
if (!jwtRefreshSecret) {
  throw new Error('JWT_REFRESH_SECRET is required. Please set it in your .env file or environment variables.');
}

// Generate Access Token
const generateAccessToken = (payload) => {
  if (!jwtSecret) {
    throw new Error('JWT_SECRET is not configured');
  }
  return jwt.sign(payload, jwtSecret, { expiresIn: jwtExpiresIn });
};

// Generate Refresh Token
const generateRefreshToken = (payload) => {
  if (!jwtRefreshSecret) {
    throw new Error('JWT_REFRESH_SECRET is not configured');
  }
  return jwt.sign(payload, jwtRefreshSecret, { expiresIn: jwtRefreshExpiresIn });
};

// Verify Access Token
const verifyAccessToken = (token) => {
  try {
    return jwt.verify(token, jwtSecret);
  } catch (error) {
    return null;
  }
};

// Verify Refresh Token
const verifyRefreshToken = (token) => {
  try {
    return jwt.verify(token, jwtRefreshSecret);
  } catch (error) {
    return null;
  }
};

// Generate 2FA Secret
const generate2FASecret = (email) => {
  const secret = speakeasy.generateSecret({
    name: `Immediate Salary (${email})`,
    issuer: 'Immediate Salary',
    length: 20
  });

  return {
    secret: secret.base32,
    otpauthUrl: secret.otpauth_url
  };
};

// Generate QR Code for 2FA
const generate2FAQRCode = async (otpauthUrl) => {
  try {
    const qrCodeDataUrl = await QRCode.toDataURL(otpauthUrl);
    return qrCodeDataUrl;
  } catch (error) {
    throw new Error('Failed to generate QR code');
  }
};

const { decryptSecret } = require('./totpCrypto');

// Verify 2FA Token. Window is one step. Encrypted secrets are opened first.
const verify2FAToken = (secret, token) => {
  const detailed = verifyTotpDetailed(secret, token, null);
  return detailed.ok;
};

const verifyTotpDetailed = (secret, token, lastStep) => {
  const plain = decryptSecret(secret);
  if (!plain || !token) return { ok: false, step: null };
  const result = speakeasy.totp.verifyDelta({
    secret: plain,
    encoding: 'base32',
    token: String(token).replace(/\s/g, ''),
    window: 1,
  });
  if (!result) return { ok: false, step: null };
  const step = Math.floor(Date.now() / 30000) + Number(result.delta || 0);
  if (lastStep != null && step <= Number(lastStep)) {
    return { ok: false, step, replay: true };
  }
  return { ok: true, step };
};

// Generate backup codes — cryptographically secure (CRIT-05 fix)
const generateBackupCodes = (count = 10) => {
  return Array.from({ length: count }, () =>
    crypto.randomBytes(5).toString('hex').toUpperCase()
  );
};

// Decode token without verification (for debugging)
const decodeToken = (token) => {
  return jwt.decode(token);
};

module.exports = {
  generateAccessToken,
  generateRefreshToken,
  verifyAccessToken,
  verifyRefreshToken,
  generate2FASecret,
  generate2FAQRCode,
  verify2FAToken,
  verifyTotpDetailed,
  generateBackupCodes,
  decodeToken
};
