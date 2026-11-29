/**
 * Digitap Digi-Sign (Aadhaar e-Sign) — Guide v1.9
 * Base: https://api.digitap.ai/ent | UAT https://apidemo.digitap.work/ent
 * Auth: Authorization Basic base64(client_id:client_secret)
 *
 * Flow: generate-esign → PUT PDF to presigned URL → standalone signing page → webhook / get-esign-doc
 * Never logs full mobile, email, or Aadhaar.
 */
const axios = require('axios');
const config = require('../../config/dotenvConfig');
const { CircuitBreaker, createRetriableAxios } = require('../../utils/infra/retry');

const esignCircuit = new CircuitBreaker({
  name: 'DigitapEsign',
  failureThreshold: 4,
  resetTimeout: 60000,
});

const httpClient = createRetriableAxios({
  timeout: 90000,
  maxAttempts: 2,
  baseDelay: 1000,
  context: 'DigitapEsignHTTP',
});

function clientId() {
  return String(
    config.digitapEsignClientId ||
      config.digitapDigilockerClientId ||
      config.digitapClientId ||
      ''
  ).trim();
}

function clientSecret() {
  return String(
    config.digitapEsignClientSecret ||
      config.digitapDigilockerClientSecret ||
      config.digitapClientSecret ||
      ''
  ).trim();
}

function apiBase() {
  return String(config.digitapEsignBaseUrl || 'https://apidemo.digitap.work/ent').replace(
    /\/$/,
    ''
  );
}

function basicAuthHeader() {
  return `Basic ${Buffer.from(`${clientId()}:${clientSecret()}`, 'utf8').toString('base64')}`;
}

function assertLiveReady() {
  if (!config.digitapEsignLiveEnabled) {
    const err = new Error(
      'Digitap Digi-Sign is not live-enabled. Set DIGITAP_ESIGN_LIVE_ENABLED=true.'
    );
    err.code = 'DIGITAP_ESIGN_NOT_LIVE';
    throw err;
  }
  if (!clientId() || !clientSecret()) {
    const err = new Error(
      'Digitap Digi-Sign credentials missing (DIGITAP_ESIGN_CLIENT_ID/SECRET or DigiLocker / DIGITAP_CLIENT_ID/SECRET).'
    );
    err.code = 'DIGITAP_ESIGN_CONFIG';
    throw err;
  }
}

function authHeaders() {
  return {
    'Content-Type': 'application/json',
    accept: 'application/json',
    Authorization: basicAuthHeader(),
  };
}

function isEsignTemplateNotFound(data) {
  const msg = String(
    data?.message || data?.msg || data?.error || data?.digitap?.message || ''
  ).toLowerCase();
  return msg.includes('template not found') || msg.includes('esign doc template');
}

function templateNotFoundError(templateId, digitapBody, status) {
  const shown = String(templateId || 'ALL');
  const err = new Error(
    `E-sign template is not set up on Digitap for this enterprise (templateId=${shown}). ` +
      'Ask Digitap to enable or create the Digi-Sign template, then set DIGITAP_ESIGN_TEMPLATE_ID ' +
      'to that exact name and restart the API.'
  );
  err.code = 'DIGITAP_ESIGN_TEMPLATE';
  err.status = status || 401;
  err.digitap = digitapBody || null;
  return err;
}

/**
 * S3 presigned URLs answer with an XML body, which arrives as a Buffer on
 * arraybuffer responses and logs as unreadable bytes. Decode it.
 */
function decodeErrorBody(data) {
  if (!data) return null;
  if (Buffer.isBuffer(data) || data instanceof ArrayBuffer) {
    return Buffer.from(data).toString('utf8').slice(0, 400);
  }
  return data;
}

function mapHttpError(error, fallback) {
  const data = decodeErrorBody(error.response?.data);
  const xmlMessage =
    typeof data === 'string' ? (data.match(/<Message>([^<]+)<\/Message>/) || [])[1] : null;
  const xmlCode =
    typeof data === 'string' ? (data.match(/<Code>([^<]+)<\/Code>/) || [])[1] : null;
  const msg =
    (typeof data === 'object' && (data.message || data.msg || data.error)) ||
    xmlMessage ||
    error.message ||
    fallback;
  const err = new Error(xmlCode ? `${msg} (${xmlCode})` : String(msg));
  err.code = data?.errorCode || data?.code || xmlCode || 'DIGITAP_ESIGN_HTTP';
  err.status = error.response?.status;
  err.digitap = data;
  return err;
}

/**
 * Standalone web signing URL (Guide §Standalone URL Flow) — fallback only.
 * Prefer Digitap's `eSignUrl` from generate-esign when present.
 */
function buildStandaloneUrl(docId) {
  if (!docId) return null;
  const page = String(
    config.digitapEsignSdkPage || 'https://sdk.digitap.ai/e-sign/templateesignprocess.html'
  ).replace(/\?.*$/, '');
  const params = new URLSearchParams({
    docId: String(docId),
    redirect_url: String(config.digitapEsignRedirectUrl || ''),
    error_url: String(config.digitapEsignErrorUrl || ''),
  });
  return `${page}?${params.toString()}`;
}

/** Digitap generate-esign model may use eSignUrl / esignUrl / e_sign_url. */
function pickESignUrlFromModel(model) {
  if (!model || typeof model !== 'object') return null;
  const raw = model.eSignUrl || model.esignUrl || model.e_sign_url || model.signingUrl || null;
  if (raw == null) return null;
  const text = String(raw).trim();
  return text || null;
}

/**
 * Prefer Digitap-issued signing URL; rebuild SDK URL from docId only as fallback.
 * @param {{ eSignUrl?: string|null, docId?: string|null }} input
 */
function resolveSigningUrl(input = {}) {
  const fromDigitap = input.eSignUrl != null ? String(input.eSignUrl).trim() : '';
  if (fromDigitap) return fromDigitap;
  return buildStandaloneUrl(input.docId) || null;
}

/** Read persisted Digitap signing link from tbl_esign_documents.esign_response JSON. */
function readStoredSigningLink(esignResponse) {
  let raw = esignResponse;
  if (raw == null || raw === '') return null;
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!raw || typeof raw !== 'object') return null;
  const url = raw.signingLink || raw.eSignUrl || raw.esignUrl || raw.e_sign_url || null;
  const text = url != null ? String(url).trim() : '';
  return text || null;
}

/** Digio Web SDK session fields from stored esign_response. */
function readStoredDigioEsignSession(esignResponse) {
  let raw = esignResponse;
  if (raw == null || raw === '') {
    return { signingLink: null, tokenId: null, identifier: null, docId: null };
  }
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      return { signingLink: null, tokenId: null, identifier: null, docId: null };
    }
  }
  if (!raw || typeof raw !== 'object') {
    return { signingLink: null, tokenId: null, identifier: null, docId: null };
  }
  const nested = raw.digio_response && typeof raw.digio_response === 'object' ? raw.digio_response : null;
  const party =
    (Array.isArray(raw.signing_parties) && raw.signing_parties[0]) ||
    (Array.isArray(nested?.signing_parties) && nested.signing_parties[0]) ||
    null;
  const pickTok = (tok) => {
    if (!tok) return null;
    if (typeof tok === 'string') return tok;
    return tok.id || tok.token || tok.access_token || null;
  };
  const tokenId =
    raw.tokenId ||
    pickTok(raw.access_token) ||
    pickTok(party?.access_token) ||
    pickTok(nested?.access_token) ||
    null;
  const identifier =
    raw.identifier ||
    party?.identifier ||
    raw.customer_identifier ||
    nested?.customer_identifier ||
    null;
  const docId = raw.docId || raw.document_id || raw.id || nested?.id || null;
  const signingLink =
    raw.signingLink || raw.accessUrl || raw.signingUrl || raw.eSignUrl || raw.esignUrl || null;
  return {
    signingLink: signingLink ? String(signingLink).trim() : null,
    tokenId: tokenId ? String(tokenId).trim() : null,
    identifier: identifier ? String(identifier).trim() : null,
    docId: docId ? String(docId).trim() : null,
  };
}

/**
 * POST /v1/generate-esign → docId + PUT upload URL
 */
async function generateEsign({
  uniqueId,
  signers,
  reason,
  templateId,
  fileName,
} = {}) {
  assertLiveReady();
  if (!uniqueId || !fileName || !Array.isArray(signers) || !signers.length) {
    const err = new Error('uniqueId, fileName, and signers are required for Digi-Sign');
    err.code = 'DIGITAP_ESIGN_INPUT';
    throw err;
  }

  const body = {
    uniqueId: String(uniqueId).slice(0, 100),
    signers: signers.map((s) => ({
      name: String(s.name || '').slice(0, 75),
      ...(s.mobile ? { mobile: String(s.mobile).replace(/\D/g, '').slice(-10) } : {}),
      ...(s.email ? { email: String(s.email).trim() } : {}),
      ...(s.location ? { location: String(s.location).slice(0, 100) } : {}),
    })),
    reason: String(reason || 'Loan Agreement').slice(0, 200),
    templateId: String(templateId || config.digitapEsignTemplateId || 'ALL'),
    fileName: String(fileName).slice(0, 200),
  };

  console.info(
    `[DigitapEsign] generate-esign uniqueId=${body.uniqueId} templateId=${body.templateId} fileName=${body.fileName}`
  );

  return esignCircuit.execute(async () => {
    try {
      const response = await httpClient.post(`${apiBase()}/v1/generate-esign`, body, {
        headers: authHeaders(),
        validateStatus: (s) => s >= 200 && s < 600,
      });
      const data = response.data || {};
      if (response.status >= 400 || String(data.code) !== '200') {
        if (isEsignTemplateNotFound(data)) {
          throw templateNotFoundError(body.templateId, data, response.status);
        }
        throw Object.assign(
          new Error(data.message || data.msg || `HTTP ${response.status}`),
          {
            code: data.errorCode || data.code || 'DIGITAP_ESIGN_GENERATE',
            status: response.status,
            digitap: data,
          }
        );
      }
      const model = data.model || {};
      const transactionId =
        model.transactionId ||
        model.transaction_id ||
        model.txnId ||
        model.txn_id ||
        data.transactionId ||
        null;
      const eSignUrl = pickESignUrlFromModel(model);
      console.info(
        `[DigitapEsign] generate-esign ok docId=${model.docId || 'n/a'} transactionId=${transactionId || 'n/a'}` +
          (eSignUrl ? ' hasESignUrl=1' : ' hasESignUrl=0') +
          // Digitap may only issue transactionId at SDK/sign time — record the shape to confirm
          (transactionId ? '' : ` modelKeys=${Object.keys(model).join(',') || 'none'}`)
      );
      return {
        docId: model.docId || null,
        uploadUrl: model.url || null,
        eSignUrl,
        transactionId,
        templateId: body.templateId,
        uniqueId: body.uniqueId,
        raw: data,
      };
    } catch (error) {
      if (error.code === 'DIGITAP_ESIGN_TEMPLATE') throw error;
      if (error.code && error.digitap) {
        if (isEsignTemplateNotFound(error.digitap) || isEsignTemplateNotFound(error)) {
          throw templateNotFoundError(body.templateId, error.digitap, error.status);
        }
        throw error;
      }
      const mapped = mapHttpError(error, 'Digitap generate-esign failed');
      if (isEsignTemplateNotFound(mapped.digitap) || isEsignTemplateNotFound(mapped)) {
        throw templateNotFoundError(body.templateId, mapped.digitap, mapped.status);
      }
      throw mapped;
    }
  });
}

/**
 * PUT PDF bytes to DigiTap S3 presigned URL (valid ~30 min).
 */
async function uploadDocument(putUrl, pdfBuffer) {
  if (!putUrl || !pdfBuffer) {
    const err = new Error('upload URL and PDF buffer are required');
    err.code = 'DIGITAP_ESIGN_UPLOAD_INPUT';
    throw err;
  }
  try {
    const response = await axios.put(putUrl, pdfBuffer, {
      headers: {
        'Content-Type': 'application/pdf',
      },
      timeout: 120000,
      maxBodyLength: Infinity,
      maxContentLength: Infinity,
      validateStatus: (s) => s >= 200 && s < 300,
    });
    return { status: response.status };
  } catch (error) {
    throw mapHttpError(error, 'Digitap e-sign PDF upload (PUT) failed');
  }
}

const SIGNED_SIGNER_STATES = new Set(['signed', 'completed', 'success']);

/** Digitap puts the PDF on url, downloadUrl, or signedUrl depending on the call. */
function esignDownloadUrlFromModel(model) {
  if (!model || typeof model !== 'object') return null;
  const url = model.url || model.downloadUrl || model.download_url || model.signedUrl || model.signed_url || null;
  if (url == null) return null;
  const text = String(url).trim();
  return text || null;
}

function signerProgressValue(signer) {
  if (!signer || typeof signer !== 'object') return '';
  return String(signer.state || signer.status || signer.signerStatus || '').trim().toLowerCase();
}

function isDigitapSignerSigned(signer) {
  return SIGNED_SIGNER_STATES.has(signerProgressValue(signer));
}

/**
 * Poll path: a download URL plus a signed signer (or no signer list yet).
 */
function isDigitapEsignComplete(meta = {}) {
  const downloadUrl = meta.downloadUrl || esignDownloadUrlFromModel(meta);
  if (!downloadUrl) return false;
  const signers = Array.isArray(meta.signers) ? meta.signers : [];
  if (!signers.length) return true;
  return signers.some(isDigitapSignerSigned);
}

/** Webhook path: empty signer list still means Digitap finished the document. */
function webhookHasSignedSigner(signers) {
  const list = Array.isArray(signers) ? signers : [];
  if (!list.length) return true;
  return list.some(isDigitapSignerSigned);
}

function readPreviousEsignDocId(esignResponse) {
  let raw = esignResponse;
  if (raw == null || raw === '') return null;
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!raw || typeof raw !== 'object') return null;
  const id = raw.previous_doc_id || raw.previousDocId || null;
  const text = id != null ? String(id).trim() : '';
  return text || null;
}

/**
 * POST /v1/get-esign-doc → download URL + signer meta
 */
async function getEsignDoc(docId) {
  assertLiveReady();
  if (!docId) {
    const err = new Error('docId is required for get-esign-doc');
    err.code = 'DIGITAP_ESIGN_DOC_INPUT';
    throw err;
  }

  return esignCircuit.execute(async () => {
    try {
      const response = await httpClient.post(
        `${apiBase()}/v1/get-esign-doc`,
        { docId: String(docId) },
        {
          headers: authHeaders(),
          validateStatus: (s) => s >= 200 && s < 600,
        }
      );
      const data = response.data || {};
      if (response.status >= 400 || String(data.code) !== '200') {
        throw Object.assign(
          new Error(data.message || data.msg || `HTTP ${response.status}`),
          {
            code: data.errorCode || data.code || 'DIGITAP_ESIGN_GET_DOC',
            digitap: data,
          }
        );
      }
      const model = data.model || {};
      return {
        docId: model.docId || docId,
        downloadUrl: esignDownloadUrlFromModel(model),
        signers: Array.isArray(model.signers) ? model.signers : [],
        raw: data,
      };
    } catch (error) {
      if (error.code && error.digitap) throw error;
      throw mapHttpError(error, 'Digitap get-esign-doc failed');
    }
  });
}

/**
 * Download signed PDF bytes from a DigiTap presigned GET URL.
 */
async function downloadSignedPdf(downloadUrl) {
  if (!downloadUrl) {
    const err = new Error('download URL is required');
    err.code = 'DIGITAP_ESIGN_DOWNLOAD_INPUT';
    throw err;
  }
  try {
    const response = await axios.get(downloadUrl, {
      responseType: 'arraybuffer',
      timeout: 120000,
      validateStatus: (s) => s >= 200 && s < 300,
    });
    const buf = Buffer.from(response.data);
    if (!buf.length || buf.slice(0, 4).toString() !== '%PDF') {
      const err = new Error('Downloaded file is not a valid PDF');
      err.code = 'DIGITAP_ESIGN_BAD_PDF';
      throw err;
    }
    return buf;
  } catch (error) {
    if (error.code === 'DIGITAP_ESIGN_BAD_PDF') throw error;
    throw mapHttpError(error, 'Digitap signed PDF download failed');
  }
}

module.exports = {
  generateEsign,
  uploadDocument,
  getEsignDoc,
  downloadSignedPdf,
  buildStandaloneUrl,
  pickESignUrlFromModel,
  resolveSigningUrl,
  readStoredSigningLink,
  readStoredDigioEsignSession,
  assertLiveReady,
  apiBase,
  clientId,
  isEsignTemplateNotFound,
  esignDownloadUrlFromModel,
  isDigitapSignerSigned,
  isDigitapEsignComplete,
  webhookHasSignedSigner,
  readPreviousEsignDocId,
};
