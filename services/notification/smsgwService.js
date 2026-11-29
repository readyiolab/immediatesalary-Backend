const axios = require('axios');
const {
  smsgwUsername,
  smsgwPassword,
  smsgwFrom,
  smsgwPeId,
  smsgwOtpTemplateId,
  smsgwBaseUrl,
} = require('../../config/dotenvConfig');

const normalizeMobile10 = (mobile) => {
  const digits = String(mobile || '').replace(/\D/g, '');
  if (digits.length >= 10) return digits.slice(-10);
  return digits;
};

/** Gateway expects country code without +: 91XXXXXXXXXX */
const toGatewayMobile = (mobile) => {
  const ten = normalizeMobile10(mobile);
  if (ten.length !== 10) return ten;
  return `91${ten}`;
};

/** Reject empty / common placeholder secrets so we never hit the gateway with fake creds. */
const isPlaceholderPassword = (value) => {
  const v = String(value || '').trim();
  if (!v) return true;
  // Aggregator sheets sometimes issue the literal password "PASSWORD"; allow only when opted in.
  if (
    process.env.SMSGW_ACCEPT_LITERAL_PASSWORD === 'true' &&
    /^password$/i.test(v)
  ) {
    return false;
  }
  return /^(password|pass|changeme|secret|xxxx+|your_?password)$/i.test(v);
};

/**
 * True only when every SMSGW_* field is set for a real send.
 * Requires explicit SMSGW_FROM or DLT_SMS_HEADER (does not treat the code default
 * "BEFORE" as configured). Rejects placeholder passwords like "PASSWORD"
 * unless SMSGW_ACCEPT_LITERAL_PASSWORD=true.
 */
const isSmsgwConfigured = () => {
  const from = String(process.env.SMSGW_FROM || process.env.DLT_SMS_HEADER || '').trim();
  return Boolean(
    smsgwUsername &&
      smsgwPassword &&
      !isPlaceholderPassword(smsgwPassword) &&
      from &&
      smsgwPeId &&
      smsgwOtpTemplateId
  );
};

const summarizeBody = (body) => {
  try {
    const raw = typeof body === 'string' ? body : JSON.stringify(body);
    return String(raw).replace(/password[=:]\s*[^&\s"]+/gi, 'password=***').slice(0, 400);
  } catch {
    return '[unserializable]';
  }
};

const parseBody = (raw) => {
  if (raw == null) return null;
  if (typeof raw === 'object') return raw;
  if (typeof raw !== 'string') return { value: raw };
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmed;
    }
  }
  return trimmed;
};

/**
 * Send a transactional SMS via web.smsgw.in / SMSTAKE-compatible HTTP API.
 * Docs: GET .../smsapi/httpapi.jsp?responsetype=json
 * Success: { "status": "success", "ack_id": "..." }
 * Error:   { "status": "error", "error_code": "..." }
 */
const sendTransactionalSms = async ({ mobile, text, templateId = smsgwOtpTemplateId }) => {
  if (!isSmsgwConfigured()) {
    throw new Error('SMSGW is not fully configured (username, password, from, pe_id, template_id)');
  }
  if (!text || !String(text).trim()) {
    throw new Error('SMS text is required');
  }

  const to = toGatewayMobile(mobile);
  if (!/^91[6-9]\d{9}$/.test(to)) {
    throw new Error('Invalid mobile number for SMSGW');
  }

  const params = {
    username: smsgwUsername,
    password: smsgwPassword,
    from: smsgwFrom,
    to,
    text: String(text),
    pe_id: smsgwPeId,
    template_id: templateId,
    responsetype: 'json',
    coding: '0',
    flash: '0',
  };

  const response = await axios.get(smsgwBaseUrl, {
    params,
    timeout: 15000,
    // Accept text/plain JSON bodies from older gateways
    transformResponse: [(data) => data],
    responseType: 'text',
  });

  const body = parseBody(response.data);

  // Legacy nested Error object
  if (body && typeof body === 'object' && (body.Error?.ErrorCode || body.ErrorCode)) {
    const code = body.Error?.ErrorCode || body.ErrorCode;
    const desc = body.Error?.ErrorDesc || body.ErrorDesc || 'SMSGW send failed';
    throw new Error(`SMSGW ${code}: ${desc}`);
  }

  // SMSTAKE / smsgw JSON: { status, ack_id } | { status, error_code }
  if (body && typeof body === 'object') {
    const status = String(body.status || body.Status || '').toLowerCase();
    const errorCode = body.error_code || body.errorCode || body.ErrorCode;
    if (status === 'error' || errorCode) {
      throw new Error(`SMSGW ${errorCode || 'error'}: ${body.error_desc || body.message || 'send failed'}`);
    }

    const ackid =
      body.ack_id ||
      body.ackid ||
      body.AckId ||
      body.ackId ||
      body.data?.ack_id ||
      body.data?.ackid;
    const msgid =
      body.msgid ||
      body.MsgId ||
      body.msg_id ||
      body.messageId ||
      body.data?.msgid;

    if (status === 'success' || ackid || msgid) {
      const messageId = Array.isArray(msgid) ? msgid[0] : msgid;
      return {
        success: true,
        channel: 'smsgw',
        messageId: messageId || ackid || 'ok',
        ackid: ackid || null,
      };
    }
  }

  // Plain XML / panel string fallback
  if (typeof body === 'string') {
    // <errordesc:Incorrect Username Password...,errorcode:04 />
    const inlineErr = body.match(
      /errordesc\s*:\s*([^,<]+)[\s\S]*?errorcode\s*:\s*(\d+)/i
    );
    if (inlineErr) {
      throw new Error(`SMSGW ${inlineErr[2].trim()}: ${inlineErr[1].trim()}`);
    }
    if (/<Error[\s>]/i.test(body) || /errorcode\s*:/i.test(body)) {
      const descMatch =
        body.match(/<ErrorDesc>([^<]*)<\/ErrorDesc>/i) ||
        body.match(/errordesc\s*:\s*([^,<]+)/i);
      const codeMatch =
        body.match(/<ErrorCode>([^<]*)<\/ErrorCode>/i) ||
        body.match(/errorcode\s*:\s*(\d+)/i);
      const code = codeMatch?.[1]?.trim() || 'error';
      throw new Error(`SMSGW ${code}: ${descMatch?.[1]?.trim() || body.slice(0, 200)}`);
    }
    const ackMatch = body.match(/<(?:ackid|ack_id)>([^<]*)<\/(?:ackid|ack_id)>/i);
    const msgMatch = body.match(/<(?:msgid|msg_id)>([^<]*)<\/(?:msgid|msg_id)>/i);
    if (ackMatch || msgMatch) {
      return {
        success: true,
        channel: 'smsgw',
        messageId: (msgMatch?.[1] || ackMatch?.[1] || '').trim(),
        ackid: (ackMatch?.[1] || '').trim(),
      };
    }
    // Bare success tokens some panels return
    if (/^(success|ok|submitted)\b/i.test(body.trim())) {
      return {
        success: true,
        channel: 'smsgw',
        messageId: body.trim().slice(0, 80),
        ackid: null,
      };
    }
  }

  console.error('[SMSGW] Unrecognized response:', summarizeBody(body ?? response.data));
  throw new Error('SMSGW returned an unrecognized response');
};

module.exports = {
  isSmsgwConfigured,
  isPlaceholderPassword,
  sendTransactionalSms,
  normalizeMobile10,
  toGatewayMobile,
};
