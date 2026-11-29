/**
 * Payload Encryption/Decryption
 * MED-01 fix: Replaced CryptoJS (weak CBC defaults) with native crypto AES-256-GCM.
 * Uses authenticated encryption — tamper-proof and standard.
 */

const crypto = require('crypto');
const { payloadEncryptionKey } = require('../../config/dotenvConfig');

// Derive a 32-byte key from config or fallback
const DERIVED_KEY = payloadEncryptionKey 
    ? crypto.createHash('sha256').update(payloadEncryptionKey).digest()
    : null;

/**
 * Encrypt a Javascript object payload into an AES-256-GCM cipher text
 * @param {Object|Array|string} payload 
 * @returns {string} Encrypted string (iv:authTag:ciphertext, all base64)
 */
function encryptPayload(payload) {
    try {
        if (payload === undefined || payload === null) return payload;
        const jsonString = JSON.stringify(payload);
        const iv = crypto.randomBytes(12); // 96 bits for GCM
        const cipher = crypto.createCipheriv('aes-256-gcm', DERIVED_KEY, iv);

        let encrypted = cipher.update(jsonString, 'utf8', 'base64');
        encrypted += cipher.final('base64');
        const authTag = cipher.getAuthTag().toString('base64');

        return `${iv.toString('base64')}:${authTag}:${encrypted}`;
    } catch (err) {
        console.error('Payload encryption failed');
        throw new Error('Encryption failed');
    }
}

/**
 * Decrypt an AES-256-GCM cipher text payload back into a Javascript object
 * @param {string} ciphertext 
 * @returns {Object|Array|string} Decrypted object
 */
function decryptPayload(ciphertext) {
    try {
        if (!ciphertext) return ciphertext;

        const parts = ciphertext.split(':');
        if (parts.length !== 3) {
            throw new Error('Malformed encrypted payload');
        }

        const [ivB64, authTagB64, encryptedB64] = parts;
        const iv = Buffer.from(ivB64, 'base64');
        const authTag = Buffer.from(authTagB64, 'base64');

        const decipher = crypto.createDecipheriv('aes-256-gcm', DERIVED_KEY, iv);
        decipher.setAuthTag(authTag);

        let decrypted = decipher.update(encryptedB64, 'base64', 'utf8');
        decrypted += decipher.final('utf8');

        if (!decrypted) {
            throw new Error('Malformed or incorrectly encrypted payload');
        }

        return JSON.parse(decrypted);
    } catch (err) {
        console.error('Payload decryption failed');
        throw new Error('Decryption failed');
    }
}

module.exports = {
    encryptPayload,
    decryptPayload
};
