/** Direct Credgenx CRIF combined report API. */
const axios = require('axios');
const config = require('../../config/dotenvConfig');
const digitapCreditAnalyticsService = require('./digitapCreditAnalyticsService');
const { mapDigitapCrifResponse } = require('../../modules/credit-decision/integrations/digitapCrifMapper');

const CRIF_URL = 'https://crif.credgenx.com/api/credit-report/individual/crif/combined';

function dateForCrif(value) {
  const raw = String(value || '').trim();
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(raw)) return raw;
  const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : raw;
}

function buildCrifBody(payload) {
  const body = {
    first_name: String(payload.first_name || '').trim(),
    last_name: String(payload.last_name || '').trim(),
    mobile_number: String(payload.mobile_no || '').replace(/\D/g, '').slice(-10),
    pan_number: String(payload.pan || '').toUpperCase().trim(),
    dob: dateForCrif(payload.date_of_birth),
    gender: String(payload.gender || '').toLowerCase() === 'male' ? 'Male' : 'Female',
    email: String(payload.email || '').trim(),
    address: String(payload.address || '').trim(),
    city: String(payload.city || '').replace(/[^A-Za-z ]/g, ' ').replace(/\s+/g, ' ').trim(),
    state: String(payload.state || '').trim(),
    pincode: String(payload.pincode || '').replace(/\D/g, '').slice(0, 6),
  };
  const invalid = Object.entries(body).filter(([key, value]) => key !== 'email' && !value).map(([key]) => key);
  if (invalid.length) {
    const err = new Error(`CRIF applicant incomplete: ${invalid.join(', ')}`);
    err.code = 'CRIF_VALIDATION';
    throw err;
  }
  if (!config.crifApiKey) {
    const err = new Error('CRIF_API_KEY is not configured on the server.');
    err.code = 'CRIF_CONFIG';
    throw err;
  }
  return body;
}

async function fetchAndStoreReport({ userId, applicationId = null, force = false, overrides = null } = {}) {
  if (!userId) throw new Error('Missing userId for CRIF fetch');
  if (!force) {
    const reusable = await digitapCreditAnalyticsService.findReusableReport(userId, applicationId);
    if (reusable) return { ...reusable, reused: true, tradelines: [] };
  }
  return require('../../utils/infra/distributedLock').coalesce(`crif:combined:${userId}`, async () => {
    if (!force) {
      const reusable = await digitapCreditAnalyticsService.findReusableReport(userId, applicationId);
      if (reusable) return { ...reusable, reused: true, tradelines: [] };
    }
    const applicant = await digitapCreditAnalyticsService.loadApplicantBundle(userId);
    const payload = overrides ? { ...applicant.payloadBase, ...overrides } : applicant.payloadBase;
    const body = buildCrifBody(payload);
    // CRIF pulls are billable and are not retried here. Give the first request the full documented window.
    const response = await axios.post(CRIF_URL, body, {
      headers: { Authorization: `Bearer ${config.crifApiKey}`, 'Content-Type': 'application/json' },
      timeout: 65000,
      maxBodyLength: 100 * 1024,
      validateStatus: () => true,
    });
    const requestId = response.headers?.['x-request-id'] || null;
    const report = response.data?.data?.credit_report;
    if (response.status < 200 || response.status >= 300 || !report) {
      const reason = response.data?.message || (!report ? 'no report returned' : 'request failed');
      const err = new Error(`CRIF ${response.status}: ${reason}${requestId ? ` (request ${requestId})` : ''}`);
      err.code = 'CRIF_API_ERROR';
      err.statusCode = response.status;
      err.providerRequestId = requestId;
      throw err;
    }
    const mappedBundle = mapDigitapCrifResponse(response.data, {
      httpStatus: response.status,
      providerRequestId: requestId,
    });
    const mapped = {
      ...mappedBundle.mapped,
      report_id: requestId || mappedBundle.mapped.report_id,
      report_date: mappedBundle.mapped.report_date,
      report_fetched_via: 'crif_credgenx',
      provider: 'crif_credgenx',
      provider_result_code: 101,
      provider_request_id: requestId,
      http_status: response.status,
      is_verified: mappedBundle.mapped.cibil_score != null ? 1 : 0,
      verification_status: mappedBundle.mapped.cibil_score != null ? 'verified' : 'no_score',
      raw_report_json: response.data,
      tradelines: mappedBundle.tradelines,
      identity_variations: mappedBundle.mapped.identity_variations,
    };
    mapped.expires_at = new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10);
    return digitapCreditAnalyticsService.persistMappedReport({
      mapped,
      userId,
      applicationId,
      pdfMeta: null,
      requestSnapshot: { provider: 'crif_credgenx', requestId },
    });
  });
}

module.exports = { fetchAndStoreReport };
