const axios = require('axios');
const crypto = require('crypto');
const {
  vextroBaseUrl,
  vextroApiKey,
  vextroWhatsAppId,
  vextroOtpTemplate,
  vextroOtpLanguage,
  vextroWhatsAppEnabled,
  vextroConnectorUrl,
  vextroConnectorId,
  vextroConnectorSecret,
} = require('../../config/dotenvConfig');

/**
 * Normalizes Indian mobile number to the 12-digit format accepted by Vextro WhatsApp:
 * Country code prefix 91 followed by 10 digits without '+' or spaces, e.g. "917084380147".
 *
 * @param {string|number} mobile
 * @returns {string}
 */
function normalizeWhatsAppNumber(mobile) {
  if (!mobile) return '';
  const digits = String(mobile).replace(/\D/g, '');

  if (digits.length === 10) {
    return `91${digits}`;
  }
  if (digits.length === 12 && digits.startsWith('91')) {
    return digits;
  }
  if (digits.length > 10) {
    return `91${digits.slice(-10)}`;
  }
  return digits;
}

/**
 * Send WhatsApp OTP message using Vextro template API
 * Endpoint: POST /public/v1/api/messages/send-template
 *
 * @param {string|number} mobile - Recipient mobile number
 * @param {string|number} otp - 6-digit verification code
 * @param {object} [options] - Additional options / overrides
 * @returns {Promise<object>}
 */
async function sendWhatsAppOTP(mobile, otp, options = {}) {
  const formattedTo = normalizeWhatsAppNumber(mobile);
  if (!formattedTo || formattedTo.length < 12) {
    throw new Error(`Invalid mobile number for WhatsApp delivery: ${mobile}`);
  }

  const apiKey = options.apiKey || vextroApiKey;
  const whatsappId = options.whatsappId || vextroWhatsAppId;
  const templateName = options.templateName || vextroOtpTemplate || 'login_otp_copy';
  const language = options.language || vextroOtpLanguage || 'en_GB';
  const baseUrl = options.baseUrl || vextroBaseUrl || 'https://api.vextro.net/public/v1/api';

  if (!apiKey || !whatsappId) {
    if (process.env.NODE_ENV === 'development') {
      console.log(`[DEV WhatsApp OTP] To: ${formattedTo}, OTP: ${otp} (Vextro credentials not set)`);
      return { success: true, devMode: true, message: 'OTP logged in dev mode' };
    }
    throw new Error('Vextro WhatsApp API credentials not configured');
  }

  const idempotencyKey =
    options.idempotencyKey ||
    `otp-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;

  const stringOtp = String(otp).trim();
  const payload = {
    whatsappId: String(whatsappId),
    to: formattedTo,
    template: {
      name: templateName,
      language: language,
    },
    params: {
      body: [stringOtp],
      buttons: [[stringOtp]],
    },
  };

  const endpoint = `${baseUrl.replace(/\/+$/, '')}/messages/send-template`;

  try {
    const response = await axios.post(endpoint, payload, {
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
      },
      timeout: 15000,
    });

    if (process.env.NODE_ENV === 'development') {
      console.log(
        `[Vextro WhatsApp] OTP sent to ${formattedTo}. Request ID: ${response.data?.requestId || 'ok'}`
      );
    }

    return {
      success: true,
      data: response.data,
      requestId: response.data?.requestId,
      sendRequestId: response.data?.sendRequestId,
      status: response.data?.status || 'accepted',
      channel: 'whatsapp',
      to: formattedTo,
    };
  } catch (error) {
    const errorData = error.response?.data || error.message;
    console.error('[Vextro WhatsApp] Failed to send template OTP:', errorData);
    throw new Error(
      `Failed to send WhatsApp OTP: ${
        typeof errorData === 'object' ? JSON.stringify(errorData) : errorData
      }`
    );
  }
}

/**
 * Generic WhatsApp Template Sender via Vextro Direct API
 *
 * @param {object} params
 * @param {string} params.to - Recipient phone number
 * @param {string} params.templateName - Registered WhatsApp template name
 * @param {string} [params.language='en_GB'] - Template language
 * @param {string[]} [params.bodyParams=[]] - Array of string variables for template body
 * @param {Array<string[]>} [params.buttonParams=[]] - Button url/payload parameters
 * @param {string} [params.idempotencyKey]
 * @returns {Promise<object>}
 */
async function sendWhatsAppTemplate({
  to,
  templateName,
  language = 'en_GB',
  bodyParams = [],
  buttonParams = [],
  idempotencyKey = null,
  options = {},
}) {
  const formattedTo = normalizeWhatsAppNumber(to);
  const apiKey = options.apiKey || vextroApiKey;
  const whatsappId = options.whatsappId || vextroWhatsAppId;
  const baseUrl = options.baseUrl || vextroBaseUrl || 'https://api.vextro.net/public/v1/api';

  if (!apiKey || !whatsappId) {
    throw new Error('Vextro WhatsApp API credentials not configured');
  }

  const payload = {
    whatsappId: String(whatsappId),
    to: formattedTo,
    template: {
      name: templateName,
      language: language,
    },
    params: {
      body: bodyParams.map(String),
      buttons: buttonParams.map((btn) => (Array.isArray(btn) ? btn.map(String) : [String(btn)])),
    },
  };

  const endpoint = `${baseUrl.replace(/\/+$/, '')}/messages/send-template`;
  const key = idempotencyKey || `msg-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;

  const response = await axios.post(endpoint, payload, {
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': key,
    },
    timeout: 15000,
  });

  return response.data;
}

// ============================================================================
// VEXTRO CONNECTOR INTEGRATION (M2M HMAC-SHA256 PROTOCOL)
// Reference: Vextro Developer Tools - Connector Integration Guide
// ============================================================================

/**
 * Generates HMAC-SHA256 signed headers for Vextro Connector endpoints
 * @param {string} connectorId
 * @param {string} secret
 * @param {string} rawBody - The EXACT serialized JSON string to be sent
 * @returns {object}
 */
function generateConnectorSignedHeaders(connectorId, secret, rawBody) {
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const nonce = crypto.randomUUID();
  const signature = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${nonce}.${rawBody}`)
    .digest('hex');

  return {
    'Content-Type': 'application/json',
    'X-Vextro-Connector': connectorId,
    'X-Vextro-Timestamp': timestamp,
    'X-Vextro-Nonce': nonce,
    'X-Vextro-Signature': signature,
  };
}

/**
 * Execute an authenticated call to Vextro Connector endpoint
 * @param {string} path - e.g. '/handshake', '/manifest', '/events'
 * @param {object} bodyObj
 * @param {object} [options]
 * @returns {Promise<object>}
 */
async function callConnector(path, bodyObj, options = {}) {
  const connectorId = options.connectorId || vextroConnectorId;
  const secret = options.secret || vextroConnectorSecret;
  const baseUrl = options.baseUrl || vextroConnectorUrl || 'https://app.vextro.net/public/v1/connector';

  if (!connectorId || !secret) {
    throw new Error('Vextro Connector credentials (connectorId / secret) are not configured');
  }

  const rawBody = JSON.stringify(bodyObj);
  const fullUrl = `${baseUrl.replace(/\/+$/, '')}${path.startsWith('/') ? path : `/${path}`}`;

  const headers = generateConnectorSignedHeaders(connectorId, secret, rawBody);
  const response = await axios.post(fullUrl, rawBody, {
    headers,
    timeout: 15000,
  });

  return response.data;
}

/**
 * Handshake with Vextro Connector gateway to confirm credentials & status
 */
async function connectorHandshake(version = '1.0.0') {
  return callConnector('/handshake', {
    connectorId: vextroConnectorId,
    version,
  });
}

/**
 * Publish / refresh capability manifest with Vextro
 */
async function connectorPublishManifest(manifestOverride = null) {
  const defaultManifest = {
    connector: 'lendigo-microcare',
    version: '1.0.0',
    events: [
      'auth.otp_requested',
      'loan.applied',
      'loan.approved',
      'loan.disbursed',
      'payment.reminder',
    ],
    variables: {
      'auth.otp_requested': ['auth.otp', 'contact.phone', 'contact.firstname'],
      'loan.applied': ['loan.id', 'loan.amount', 'contact.phone', 'contact.firstname'],
      'loan.approved': ['loan.id', 'loan.amount', 'contact.phone', 'contact.firstname'],
      'loan.disbursed': ['loan.id', 'loan.amount', 'loan.utr', 'contact.phone', 'contact.firstname'],
      'payment.reminder': ['loan.id', 'payment.amount', 'payment.due_date', 'contact.phone', 'contact.firstname'],
    },
    actions: [],
  };

  return callConnector('/manifest', manifestOverride || defaultManifest);
}

/**
 * Deliver an event to Vextro Connector
 * @param {string} eventName - Dotted event name (e.g. 'auth.otp_requested')
 * @param {object} payload - Flat map with dotted keys matching published variables
 * @param {object} [options]
 */
async function connectorSendEvent(eventName, payload, options = {}) {
  const eventUuid = options.eventUuid || `evt_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  return callConnector('/events', {
    eventUuid,
    eventName,
    clientId: options.clientId || 'lendigo-microcare',
    entityId: options.entityId || String(Date.now()),
    occurredAt: options.occurredAt || new Date().toISOString(),
    payload,
  });
}

module.exports = {
  normalizeWhatsAppNumber,
  sendWhatsAppOTP,
  sendWhatsAppTemplate,
  generateConnectorSignedHeaders,
  callConnector,
  connectorHandshake,
  connectorPublishManifest,
  connectorSendEvent,
};
