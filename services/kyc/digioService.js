const axios = require('axios');
const path = require('path');
const config = require('../../config/dotenvConfig');

/**
 * Normalize Digio passive liveness response per API docs:
 * { score, result: PASS|FAIL|UNKNOWN, errors[] }
 * UNKNOWN is treated as FAIL (Digio recommends reattempt).
 */
function normalizeDigioLivenessResponse(data = {}) {
  const rawResult = (data.result || data.liveness_result || '').toString().trim().toUpperCase();
  const score = data.score != null && !Number.isNaN(Number(data.score)) ? Number(data.score) : null;
  const errors = Array.isArray(data.errors) ? data.errors.filter(Boolean) : [];

  const isPass = rawResult === 'PASS' || rawResult === 'SUCCESS';
  const isLive = isPass; // FAIL and UNKNOWN → not live

  let description = null;
  if (isLive) {
    description = score != null ? `Live selfie confirmed (score ${score})` : 'Live selfie confirmed';
  } else if (errors.length) {
    description = errors.join('; ');
  } else if (rawResult === 'UNKNOWN') {
    description = 'Could not confirm live selfie — please retake in bright light';
  } else if (score != null) {
    description = `Live check did not pass (score ${score})`;
  } else {
    description = 'Live selfie check did not pass';
  }

  return {
    ...data,
    score,
    result: isLive ? 'PASS' : 'FAIL',
    liveness_result: isLive ? 'PASS' : 'FAIL',
    raw_digio_result: rawResult,
    liveness_score: score,
    liveness_errors: errors,
    liveness_result_description: description,
    is_live: isLive,
  };
}

function imageContentTypeFromName(imageName) {
  const ext = path.extname(imageName || '').toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  return 'image/jpeg';
}

/**
 * Digio signing gateway host: production app.digio.in, sandbox ext.digio.in.
 */
function digioGatewayBase(baseUrl) {
  const host = String(baseUrl || '').toLowerCase();
  if (host.includes('ext.digio.in') || host.includes('sandbox')) {
    return 'https://ext.digio.in';
  }
  return 'https://app.digio.in';
}

/**
 * Digio hash routes expect the literal identifier (email with @, raw mobile).
 * Only strip characters that would break the path segment (slashes / hashes).
 */
function digioGatewayPathSegment(value) {
  return String(value || '')
    .trim()
    .replace(/[\/#?]/g, '');
}

function firstParty(response = {}) {
  const parties = Array.isArray(response.signing_parties)
    ? response.signing_parties
    : Array.isArray(response.signers)
      ? response.signers
      : [];
  return parties[0] || {};
}

function extractDigioAccessToken(response = {}, party = {}) {
  const fromObj = (tok) => {
    if (!tok) return null;
    if (typeof tok === 'string') return tok;
    return tok.id || tok.token || tok.access_token || null;
  };
  return (
    fromObj(party.access_token) ||
    fromObj(response.access_token) ||
    response.tokenId ||
    response.token_id ||
    null
  );
}

function pickDigioProvidedUrl(response = {}, party = {}) {
  const candidates = [
    party.authentication_url,
    party.signing_url,
    party.sign_url,
    party.access_url,
    response.authentication_url,
    response.signing_url,
    response.sign_url,
    response.access_url,
    response.kyc_url,
    response.url,
  ];
  for (const raw of candidates) {
    const url = String(raw || '').trim();
    if (url.startsWith('http://') || url.startsWith('https://')) return url;
  }
  return null;
}

/**
 * Digio skip-login only works with three hash segments after login.
 * Reject incomplete / over-encoded (@ as %40) URLs that land on Authenticate
 * with "Identifier is missing".
 */
function isValidDigioGatewayLoginUrl(url) {
  const raw = String(url || '').trim();
  if (!raw.startsWith('http://') && !raw.startsWith('https://')) return false;
  const hashIdx = raw.indexOf('#');
  if (hashIdx < 0) return false;
  const hash = raw.slice(hashIdx + 1); // e.g. /gateway/login/KID/mobile/GWT
  const match = hash.match(/^\/?gateway\/login\/([^/]+)\/([^/]+)\/([^/?#]+)/i);
  if (!match) return false;
  const [, idSeg, idfSeg, tokSeg] = match;
  if (!idSeg || !idfSeg || !tokSeg) return false;
  // Digio expects literal @ in email identifiers; %40 breaks skip-login.
  if (/%40/i.test(idfSeg)) return false;
  return true;
}

function buildDigioGatewayLoginUrl({ entityId, identifier, accessToken, baseUrl }) {
  if (!entityId || !identifier || !accessToken) return null;
  const gateway = digioGatewayBase(baseUrl || config.digioBaseUrl);
  const idSeg = digioGatewayPathSegment(entityId);
  const idfSeg = digioGatewayPathSegment(identifier);
  const tokSeg = digioGatewayPathSegment(accessToken);
  if (!idSeg || !idfSeg || !tokSeg) return null;
  return `${gateway}/#/gateway/login/${idSeg}/${idfSeg}/${tokSeg}`;
}

/**
 * Shared Digio hosted gateway URL (KYC KID… or eSign DID…).
 * Prefer building {gateway}/#/gateway/login/{id}/{identifier}/{GWT} from token
 * + request identifier. Use Digio-provided URLs only when they are valid
 * skip-login links (three path segments, identifier not over-encoded).
 *
 * @param {object} response - Digio API response
 * @param {string|null} baseUrl - Digio API/base host for gateway selection
 * @param {{ preferredIdentifier?: string }} [options]
 */
function resolveDigioGatewayUrl(response = {}, baseUrl = null, options = {}) {
  if (!response || typeof response !== 'object') return null;

  const party = firstParty(response);
  const preferred = String(options.preferredIdentifier || '').trim() || null;

  const entityId =
    response.id ||
    response.document_id ||
    response.kid ||
    response.request_id ||
    party.access_token?.entity_id ||
    response.access_token?.entity_id ||
    null;

  const identifier =
    preferred ||
    party.identifier ||
    party.email ||
    party.phone ||
    party.mobile ||
    response.customer_identifier ||
    response.customer_email_id ||
    response.email ||
    response.mobile ||
    response.customer_phone ||
    null;

  const accessToken = extractDigioAccessToken(response, party);
  const built = buildDigioGatewayLoginUrl({
    entityId,
    identifier,
    accessToken,
    baseUrl: baseUrl || config.digioBaseUrl,
  });
  if (built) return built;

  const provided = pickDigioProvidedUrl(response, party);
  if (provided && isValidDigioGatewayLoginUrl(provided)) return provided;
  return null;
}

/** @deprecated Use resolveDigioGatewayUrl — kept for existing imports. */
function resolveDigioSigningUrl(response = {}, baseUrl = null, options = {}) {
  return resolveDigioGatewayUrl(response, baseUrl, options);
}

/**
 * Whether Digio document details indicate the agreement is fully signed.
 */
function isDigioDocumentSigned(details = {}) {
  if (!details || typeof details !== 'object') return false;
  const agreementStatus = String(
    details.agreement_status || details.status || details.state || ''
  ).toLowerCase();
  if (['completed', 'signed', 'success'].includes(agreementStatus)) return true;

  const parties = Array.isArray(details.signing_parties)
    ? details.signing_parties
    : Array.isArray(details.signers)
      ? details.signers
      : [];
  if (!parties.length) return false;
  return parties.every((p) =>
    ['signed', 'completed', 'success'].includes(String(p.status || p.state || '').toLowerCase())
  );
}

class DigioService {
  constructor() {
    this.baseUrl = config.digioBaseUrl || 'https://ext.digio.in:444';
    this.apiBaseUrl = this.baseUrl.includes('ext.digio.in') ? this.baseUrl : 'https://api.digio.in';
    this.auth = {
      username: config.digioClientId,
      password: config.digioClientSecret
    };
  }

  /**
   * Employment Verification (Verify UAN)
   * @param {Object} uanData - { type: 'UAN', identifier (12-digit UAN), uan_history: 'YES' | 'NO', unique_request_id }
   */
  async verifyUan(uanData) {
    try {
      const payload = {
        type: 'UAN',
        identifier: uanData.identifier,
        uan_history: uanData.uan_history || 'YES',
        unique_request_id: uanData.unique_request_id || `UAN_${Date.now()}`
      };

      const response = await axios.post(`${this.apiBaseUrl}/client/v4/apis/verify/uan`, payload, {
        auth: this.auth
      });

      return response.data;
    } catch (error) {
      console.error('DigioService Error (verifyUan):', error.response ? error.response.data : error.message);
      throw new Error(error.response?.data?.message || 'UAN Verification Failed');
    }
  }

  /**
   * Professional Verification
   * @param {String} idType - ICWAI_FIRM | ICWAI_FIRM_MEMBER | ICSI_MEMBER
   * @param {Object} profData - { type, identifier, first_name, last_name, membership_number, cp_number, organization, city, unique_request_id }
   */
  async verifyProfessional(idType, profData) {
    try {
      const payload = {
        unique_request_id: profData.unique_request_id || `PROF_${Date.now()}`,
        ...profData
      };

      const response = await axios.post(`${this.apiBaseUrl}/client/v4/apis/get/${idType}`, payload, {
        auth: this.auth
      });

      return response.data;
    } catch (error) {
      console.error('DigioService Error (verifyProfessional):', error.response ? error.response.data : error.message);
      throw new Error(error.response?.data?.message || 'Professional Verification Failed');
    }
  }

  assertConfigured() {
    if (!String(this.auth?.username || '').trim() || !String(this.auth?.password || '').trim()) {
      const err = new Error(
        'Digio KYC is not configured. Set DIGIO_CLIENT_ID and DIGIO_CLIENT_SECRET in the server .env.'
      );
      err.statusCode = 503;
      throw err;
    }
  }

  /**
   * Digio hosted KYC gateway URL from createKycRequest response.
   * @param {object} response
   * @param {{ preferredIdentifier?: string }} [options]
   */
  resolveKycAccessUrl(response = {}, options = {}) {
    return resolveDigioGatewayUrl(response, this.baseUrl, options);
  }

  /**
   * Initiate Digio DigiKYC (DigiLocker / Aadhaar+PAN) via workflow template.
   * @param {Object} customerData - { customer_identifier, customer_name, customer_email, customer_phone, redirect_url }
   * @param {String} referenceId - Internal application reference
   * @param {String} templateIdOrName - Digio template_id (KTP…) or template_name (DIGILOCKER_KYC)
   */
  async createKycRequest(customerData, referenceId, templateIdOrName = null) {
    this.assertConfigured();
    try {
      const workflow =
        templateIdOrName ||
        config.digioKycTemplateId ||
        config.digioKycWorkflowName ||
        'DIGILOCKER_KYC';
      const isTemplateId = /^KTP/i.test(String(workflow).trim());

      const phone10 = String(customerData.customer_phone || customerData.mobile || '')
        .replace(/\D/g, '')
        .slice(-10);
      const hasMobile = /^[6-9]\d{9}$/.test(phone10);
      // Prefer mobile as Digio customer_identifier so GWT skip-login matches SMS flow.
      const identifier =
        customerData.customer_identifier ||
        (hasMobile ? phone10 : null) ||
        customerData.customer_email ||
        customerData.email ||
        phone10 ||
        customerData.mobile;

      const payload = {
        customer_identifier: String(identifier || '').trim(),
        customer_name: customerData.customer_name,
        reference_id: String(referenceId || '').slice(0, 60),
        notify_customer: customerData.notify_customer !== false,
        generate_access_token: true,
        request_details: {},
      };

      if (hasMobile) {
        payload.customer_phone = phone10;
      }
      if (customerData.customer_email || customerData.email) {
        payload.customer_email_id = customerData.customer_email || customerData.email;
      }
      if (customerData.redirect_url) {
        payload.request_details.redirect_url = customerData.redirect_url;
      }

      if (isTemplateId) {
        payload.template_id = String(workflow).trim();
      } else {
        payload.template_name = String(workflow).trim();
      }

      const response = await axios.post(
        `${this.apiBaseUrl}/client/kyc/v2/request/with_template`,
        payload,
        { auth: this.auth }
      );

      const data = response.data || {};
      const preferredIdentifier = payload.customer_identifier;
      const accessUrl = this.resolveKycAccessUrl(data, {
        preferredIdentifier,
      });
      const tokenId =
        data.access_token?.id ||
        (typeof data.access_token === 'string' ? data.access_token : null) ||
        null;
      return {
        ...data,
        accessUrl,
        kycUrl: accessUrl,
        tokenId,
        identifier: data.customer_identifier || preferredIdentifier || null,
      };
    } catch (error) {
      console.error('DigioService Error (createKycRequest):', error.response ? error.response.data : error.message);
      const digioMsg =
        error.response?.data?.message ||
        error.response?.data?.error ||
        error.message ||
        'Failed to initiate Digio KYC';
      const err = new Error(digioMsg);
      err.statusCode = error.response?.status || error.statusCode || 502;
      throw err;
    }
  }

  /**
   * Standalone PAN Verification (V3)
   * @param {Object} panData - { id_no, name, dob } - dob in dd/MM/yyyy
   */
  async verifyPan(panData) {
    try {
      const payload = {
        id_no: panData.id_no,
        name: panData.name,
        dob: panData.dob // Expecting dd/MM/yyyy as per doc
      };

      const response = await axios.post(`${this.baseUrl}/v3/client/kyc/fetch_id_data/PAN`, payload, {
        auth: this.auth
      });

      return response.data;
    } catch (error) {
      console.error('DigioService Error (verifyPan):', error.response ? error.response.data : error.message);
      const digioMsg =
        error.response?.data?.message ||
        error.response?.data?.error ||
        error.message ||
        'PAN Verification Failed';
      const code = error.response?.data?.code || '';
      if (
        code === 'INVALID_API_CREDENTIALS' ||
        /invalid api credentials|invalid.?credential/i.test(String(digioMsg))
      ) {
        throw new Error(
          'Digio PAN check is unavailable (invalid Digio credentials). Use Mark PAN verified after DigiLocker Aadhaar, or ask Digitap to enable PANCR on DigiLocker.'
        );
      }
      throw new Error(digioMsg);
    }
  }

  /**
   * Get the status and details of a KYC request
   * @param {String} requestId - DigiO Request ID
   */
  async getKycStatus(requestId) {
    try {
      const response = await axios.post(`${this.baseUrl}/client/kyc/v2/${requestId}/response`, {}, {
        auth: this.auth
      });

      return response.data;
    } catch (error) {
      console.error('DigioService Error (getKycStatus):', error.response ? error.response.data : error.message);
      throw new Error(error.response?.data?.message || 'Failed to fetch Digitap KYC status');
    }
  }

  /**
   * Verify Bank Account via Digio V4 Penny Drop (Synchronous)
   * @param {Object} bankData - { beneficiary_account_no, beneficiary_ifsc, beneficiary_name, validation_mode }
   * @param {String} referenceId - Internal application ID
   */
  async verifyBankAccountV4(bankData, referenceId) {
    try {
      const payload = {
        amount: bankData.amount || 1, // Default to 1 INR drop
        beneficiary_account_no: bankData.beneficiary_account_no,
        beneficiary_ifsc: bankData.beneficiary_ifsc,
        narration: 'Verify',
        unique_request_id: referenceId, // Pass unique request ID
        validation_mode: bankData.validation_mode || 'PENNY_DROP'
      };

      // If user supplied a name, Digio will fuzzy-match this and return `fuzzy_match_score`
      if (bankData.beneficiary_name) {
        payload.beneficiary_name = bankData.beneficiary_name;
      }

      // Digio V4 endpoint for Sync Verification
      const response = await axios.post(`${this.baseUrl}/v4/client/verify/bank_account`, payload, {
        auth: this.auth
      });

      return response.data;
    } catch (error) {
      console.error('DigioService Error (verifyBankAccountV4):', error.response ? error.response.data : error.message);
      throw new Error(error.response?.data?.message || error.response?.data?.error_code || 'Failed to initiate V4 Penny Drop verification');
    }
  }

  /**
   * Download media files for a completed KYC
   * @param {String} requestId - DigiO Request ID
   */
  async downloadMedia(requestId) {
    try {
      const response = await axios.get(`${this.baseUrl}/client/kyc/v2/media/${requestId}`, {
        auth: this.auth,
        responseType: 'arraybuffer'
      });

      return response.data;
    } catch (error) {
      console.error('DigioService Error (downloadMedia):', error.response ? error.response.data : error.message);
      throw new Error(error.response?.data?.message || 'Failed to download KYC media');
    }
  }
  /**
   * Create a Sign Request via Digio V2 (JSON/Base64)
   * @param {Object} signData - { base64_pdf, display_on_page, sign_coordinates, signers, expire_in_days }
   */
  async createSignRequest(signData) {
    try {
      const payload = {
          signers: signData.signers,
          expire_in_days: signData.expire_in_days || 10,
          display_on_page: signData.display_on_page || 'all',
          notify_signers: signData.notify_signers !== undefined ? signData.notify_signers : true,
          send_sign_link: signData.send_sign_link !== undefined ? signData.send_sign_link : true,
          // GWT token + Digio-hosted authentication_url so customer skips Digio login
          generate_access_token: signData.generate_access_token !== undefined
            ? signData.generate_access_token
            : true,
          include_authentication_url:
            signData.include_authentication_url !== undefined
              ? signData.include_authentication_url
              : true,
          file_data: signData.file_data || signData.base64_pdf,
          file_name: signData.file_name || 'loan_agreement.pdf'
      };

      // Add sign coordinates if provided
      if (signData.sign_coordinates) {
          payload.sign_coordinates = signData.sign_coordinates;
      }

      const response = await axios.post(`${this.baseUrl}/v2/client/document/uploadpdf`, payload, {
          auth: this.auth
      });

      const data = response.data || {};
      const preferredIdentifier =
        (Array.isArray(signData.signers) && signData.signers[0] && signData.signers[0].identifier) ||
        null;
      const accessUrl = resolveDigioGatewayUrl(data, this.baseUrl, { preferredIdentifier });
      const tokenId = extractDigioAccessToken(data, firstParty(data));
      return {
        ...data,
        accessUrl,
        signingUrl: accessUrl,
        tokenId: tokenId ? String(tokenId) : null,
        identifier: preferredIdentifier || data.customer_identifier || null,
      };
    } catch (error) {
      console.error('DigioService Error (createSignRequest):', error.response ? error.response.data : error.message);
      throw new Error(error.response?.data?.message || 'Failed to create Digio sign request');
    }
  }

  /**
   * Face Match - Compare two facial images
   * @param {Buffer} file1Buffer - First image buffer
   * @param {String} file1Name - First image filename
   * @param {Buffer} file2Buffer - Second image buffer
   * @param {String} file2Name - Second image filename
   * @param {Number} minimumMatch - Minimum threshold percentage (default: 70)
   * @param {String} uniqueRequestId - Unique request ID for traceability
   */
  async faceMatch(file1Buffer, file1Name, file2Buffer, file2Name, minimumMatch = 70, uniqueRequestId = null) {
    try {
      const FormData = require('form-data');
      const formData = new FormData();
      formData.append('file1', file1Buffer, { filename: file1Name, contentType: 'image/jpeg' });
      formData.append('file2', file2Buffer, { filename: file2Name, contentType: 'image/jpeg' });
      formData.append('minimum_match', String(minimumMatch));
      if (uniqueRequestId) {
        formData.append('unique_request_id', uniqueRequestId);
      }

      const response = await axios.post(`${this.baseUrl}/v3/client/kyc/facematch`, formData, {
        auth: this.auth,
        headers: {
          ...formData.getHeaders(),
          'accept': 'application/json'
        },
        maxContentLength: Infinity,
        maxBodyLength: Infinity
      });

      const data = response.data;
      
      // Normalize response keys (Digio uses confidence/match_result in some versions/endpoints)
      const normalizedMatchResult = (data.match_result || data.result || '').toString().toLowerCase();
      return {
        ...data,
        match_score: Number(data.match_score ?? data.confidence ?? 0),
        match_result: data.match_result ?? data.result ?? normalizedMatchResult,
        is_match: data.is_match ?? ['matched', 'match', 'pass', 'passed', 'success'].includes(normalizedMatchResult) ?? false
      };
    } catch (error) {
      console.error('DigioService Error (faceMatch):', error.response ? error.response.data : error.message);
      throw new Error(error.response?.data?.message || error.response?.data?.errors?.[0] || 'Face Match Failed');
    }
  }

  /**
   * Fuzzy Match - Compare two strings (e.g. Names or Addresses) for similarity
   * @param {String} sourceText - The source string (usually the registered/official name)
   * @param {String} targetText - The target string (usually the name returned from verification)
   * @param {String} context - 'name' or 'address'
   * @param {Number} confidence - threshold below which match fails (default: 75)
   * @param {String} referenceId - Internal reference ID
   */
  async fuzzyMatch(sourceText, targetText, context = 'name', confidence = 75, referenceId = null) {
    try {
      const payload = {
        source: { text: sourceText },
        target: { text: targetText },
        context: context,
        confidence: confidence,
        reference_id: referenceId,
        unique_request_id: `FM_${referenceId || Date.now()}_${Math.floor(Math.random() * 1000)}`
      };

      const response = await axios.post(`${this.baseUrl}/v3/client/kyc/fuzzy_match`, payload, {
        auth: this.auth
      });

      return response.data;
    } catch (error) {
      console.error('DigioService Error (fuzzyMatch):', error.response ? error.response.data : error.message);
      throw new Error(error.response?.data?.message || 'Fuzzy Match API Failed');
    }
  }

  /**
   * Liveness Check - Passive liveness detection from an image
   * @param {Buffer} imageBuffer - Image buffer
   * @param {String} imageName - Image filename
   * @param {String} uniqueRequestId - Unique request ID for traceability
   */
  async livenessCheck(imageBuffer, imageName, uniqueRequestId = null) {
    try {
      if (!imageBuffer || !Buffer.isBuffer(imageBuffer)) {
        throw new Error('Valid image buffer is required for liveness check');
      }
      if (imageBuffer.length > 5 * 1024 * 1024) {
        throw new Error('Image exceeds Digio liveness limit (5 MB)');
      }

      const FormData = require('form-data');
      const formData = new FormData();
      const contentType = imageContentTypeFromName(imageName);
      formData.append('image', imageBuffer, {
        filename: imageName || 'selfie.jpg',
        contentType,
      });
      if (uniqueRequestId) {
        formData.append('unique_request_id', uniqueRequestId);
      }

      const livenessUrl = `${this.apiBaseUrl || this.baseUrl}/v3/client/kyc/analyze/file/liveness`;
      const response = await axios.post(livenessUrl, formData, {
        auth: this.auth,
        headers: {
          ...formData.getHeaders(),
          accept: 'application/json',
        },
        maxContentLength: Infinity,
        maxBodyLength: Infinity,
        timeout: 60000,
      });

      return normalizeDigioLivenessResponse(response.data);
    } catch (error) {
      const digioBody = error.response?.data;
      console.error('DigioService Error (livenessCheck):', digioBody || error.message);
      const errMsg =
        digioBody?.message ||
        (Array.isArray(digioBody?.errors) ? digioBody.errors[0] : null) ||
        error.message ||
        'Liveness Check Failed';
      throw new Error(errMsg);
    }
  }

  /**
   * Download the signed document from Digio
   * @param {String} documentId - DigiO Document ID
   */
  async downloadSignedDocument(documentId) {
    try {
      const response = await axios.get(`${this.baseUrl}/v2/client/document/download?document_id=${documentId}`, {
          auth: this.auth,
          responseType: 'arraybuffer'
      });

      return response.data;
    } catch (error) {
      console.error('DigioService Error (downloadSignedDocument):', error.response ? error.response.data : error.message);
      throw new Error(error.response?.data?.message || 'Failed to download signed document');
    }
  }

  /**
   * Get e-sign document details / status (for polling)
   * GET /v2/client/document/{documentId}
   */
  async getDocumentDetails(documentId) {
    try {
      const response = await axios.get(`${this.baseUrl}/v2/client/document/${documentId}`, {
        auth: this.auth,
      });
      return response.data;
    } catch (error) {
      console.error('DigioService Error (getDocumentDetails):', error.response ? error.response.data : error.message);
      throw new Error(error.response?.data?.message || 'Failed to fetch Digio document details');
    }
  }
}

const digioServiceSingleton = new DigioService();

module.exports = digioServiceSingleton;
module.exports.resolveDigioSigningUrl = resolveDigioSigningUrl;
module.exports.resolveDigioGatewayUrl = resolveDigioGatewayUrl;
module.exports.isValidDigioGatewayLoginUrl = isValidDigioGatewayLoginUrl;
module.exports.isDigioDocumentSigned = isDigioDocumentSigned;
module.exports.digioGatewayBase = digioGatewayBase;
module.exports.extractDigioAccessToken = extractDigioAccessToken;
