const axios = require('axios');
const { quickEmailVerificationApiKey } = require('../../config/dotenvConfig');

/**
 * QuickEmailVerification Service
 * Docs: https://quickemailverification.com/docs
 *
 * Verifies email deliverability, disposable domains, MX records, role accounts, and typos.
 */
class QuickEmailVerificationService {
  constructor() {
    this.apiUrl = 'https://api.quickemailverification.com/v1/verify';
  }

  getApiKey() {
    return process.env.QUICK_EMAIL_VERIFICATION_API_KEY || quickEmailVerificationApiKey || '';
  }

  /**
   * Verify an email address
   * @param {string} email - Email address to verify
   * @returns {Promise<Object>} Verification details
   */
  async verifyEmail(email) {
    const rawEmail = String(email || '').trim().toLowerCase();

    if (!rawEmail || !rawEmail.includes('@')) {
      return {
        success: false,
        email: rawEmail,
        result: 'invalid',
        reason: 'invalid_format',
        message: 'Invalid email format'
      };
    }

    const apiKey = this.getApiKey();

    if (!apiKey) {
      console.warn('⚠️ [QuickEmailVerification] No API key configured. Set QUICK_EMAIL_VERIFICATION_API_KEY in .env');
      return {
        success: true,
        email: rawEmail,
        result: 'unknown',
        reason: 'api_key_not_configured',
        isDeliverable: true,
        disposable: false,
        message: 'Verification skipped (API key not configured)'
      };
    }

    // Try using official SDK if installed, otherwise fallback to direct REST API
    try {
      let client = null;
      try {
        const qev = require('quickemailverification');
        if (qev && typeof qev.client === 'function') {
          client = qev.client(apiKey).quickemailverification();
        }
      } catch {
        // SDK not installed; fall through to direct REST API
      }

      if (client && typeof client.verify === 'function') {
        const sdkResponse = await new Promise((resolve, reject) => {
          client.verify(rawEmail, (err, response) => {
            if (err) return reject(err);
            resolve(response?.body || response);
          });
        });
        return this.normalizeResponse(sdkResponse, rawEmail);
      }

      // Direct REST API call via axios
      const response = await axios.get(this.apiUrl, {
        params: { email: rawEmail },
        headers: {
          Authorization: `token ${apiKey}`,
          Accept: 'application/json'
        },
        timeout: 10000
      });

      return this.normalizeResponse(response.data, rawEmail);
    } catch (error) {
      const errResponse = error.response?.data;
      console.error('[QuickEmailVerification] API Error:', errResponse || error.message);

      return {
        success: false,
        email: rawEmail,
        result: 'unknown',
        reason: error.code === 'ECONNABORTED' ? 'timeout' : 'api_error',
        message: errResponse?.message || error.message || 'Email verification failed',
        errorDetails: errResponse || null
      };
    }
  }

  /**
   * Normalizes response object into standard format
   */
  normalizeResponse(data, email) {
    if (!data || typeof data !== 'object') {
      return {
        success: false,
        email,
        result: 'unknown',
        reason: 'invalid_api_response'
      };
    }

    const isDisposable = data.disposable === true || data.disposable === 'true';
    const isRole = data.role === true || data.role === 'true';
    const isFree = data.free === true || data.free === 'true';
    const hasMx = data.mx_record === true || data.mx_record === 'true';
    const isValid = data.result === 'valid';
    const isUnknown = data.result === 'unknown';

    return {
      success: true,
      email: data.email || email,
      user: data.user || email.split('@')[0],
      domain: data.domain || email.split('@')[1],
      result: data.result,             // 'valid' | 'invalid' | 'unknown'
      reason: data.reason,             // 'accepted_email', 'invalid_email', 'invalid_domain', 'rejected_email', etc.
      isDeliverable: isValid,          // true if valid and deliverable
      disposable: isDisposable,        // true if disposable / temporary email
      accept_all: data.accept_all === true || data.accept_all === 'true',
      role: isRole,                    // true if role email (support@, admin@, etc.)
      free: isFree,                    // true if free provider (gmail, yahoo, etc.)
      mx_record: hasMx,
      smtp_provider: data.smtp_provider || null,
      did_you_mean: data.did_you_mean || null,
      raw: data
    };
  }

  /**
   * Quick check if email is valid and not disposable
   */
  async isSafeEmail(email) {
    const res = await this.verifyEmail(email);
    return res.result !== 'invalid' && !res.disposable;
  }
}

module.exports = new QuickEmailVerificationService();
