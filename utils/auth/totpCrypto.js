const crypto = require('crypto');

const PREFIX = 'enc:v1:';

function encryptionKey() {
  const raw = process.env.TOTP_ENCRYPTION_KEY || process.env.ENCRYPTION_KEY;
  if (!raw) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('TOTP_ENCRYPTION_KEY is required in production');
    }
    return crypto.createHash('sha256').update('dev-totp-key-not-for-production').digest();
  }
  return crypto.createHash('sha256').update(String(raw)).digest();
}

function encryptSecret(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const enc = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${enc.toString('base64')}`;
}

function decryptSecret(stored) {
  if (!stored || !String(stored).startsWith(PREFIX)) return stored || null;
  const parts = String(stored).slice(PREFIX.length).split(':');
  if (parts.length !== 3) throw new Error('Invalid TOTP secret');
  const [ivB64, tagB64, dataB64] = parts;
  const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  const plain = Buffer.concat([
    decipher.update(Buffer.from(dataB64, 'base64')),
    decipher.final(),
  ]);
  return plain.toString('utf8');
}

function sealIfPlain(stored) {
  if (!stored || String(stored).startsWith(PREFIX)) return stored;
  return encryptSecret(stored);
}

function hashValue(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function hashRecoveryCode(code) {
  const normalized = String(code || '').replace(/[\s-]/g, '').toUpperCase();
  return hashValue(normalized);
}

module.exports = {
  encryptSecret,
  decryptSecret,
  sealIfPlain,
  hashValue,
  hashRecoveryCode,
};
