/**
 * Digitap Face Match + Liveness (FMFL v4)
 * Base: https://svc.digitap.ai | UAT https://svcdemo.digitap.work
 * Auth: Authorization Basic base64(client_id:client_secret)
 *
 * POST /fmfl/v4/face-liveness
 * POST /fmfl/v4/face-match
 *
 * Never logs image payloads.
 */
const FormData = require('form-data');
const config = require('../../config/dotenvConfig');
const { CircuitBreaker, createRetriableAxios } = require('../../utils/infra/retry');

const faceCircuit = new CircuitBreaker({
  name: 'DigitapFace',
  failureThreshold: 4,
  resetTimeout: 60000,
});

const httpClient = createRetriableAxios({
  timeout: 90000,
  maxAttempts: 2,
  baseDelay: 1000,
  context: 'DigitapFaceHTTP',
});

function clientId() {
  return String(config.digitapFaceClientId || config.digitapClientId || '').trim();
}

function clientSecret() {
  return String(config.digitapFaceClientSecret || config.digitapClientSecret || '').trim();
}

function apiBase() {
  return String(
    config.digitapFaceBaseUrl || config.digitapBaseUrl || 'https://svcdemo.digitap.work'
  ).replace(/\/$/, '');
}

function basicAuthHeader() {
  return `Basic ${Buffer.from(`${clientId()}:${clientSecret()}`, 'utf8').toString('base64')}`;
}

function assertLiveReady() {
  if (!config.digitapFaceLiveEnabled) {
    const err = new Error(
      'Digitap Face Match/Liveness is not live-enabled. Set DIGITAP_FACE_LIVE_ENABLED=true.'
    );
    err.code = 'DIGITAP_FACE_NOT_LIVE';
    throw err;
  }
  if (!clientId() || !clientSecret()) {
    const err = new Error(
      'Digitap Face credentials missing (DIGITAP_FACE_CLIENT_ID/SECRET or DIGITAP_CLIENT_ID/SECRET).'
    );
    err.code = 'DIGITAP_FACE_CONFIG';
    throw err;
  }
}

/** Digitap confidences are often 0–1; Digio/UI used 0–100. */
function toPercentScore(value) {
  if (value == null || value === '') return 0;
  const n = Number(value);
  if (Number.isNaN(n)) return 0;
  if (n >= 0 && n <= 1) return Math.round(n * 10000) / 100;
  return Math.round(n * 100) / 100;
}

function coerceBool(value) {
  if (value === true || value === false) return value;
  if (typeof value === 'string') {
    const v = value.trim().toLowerCase();
    if (v === 'true' || v === '1' || v === 'yes') return true;
    if (v === 'false' || v === '0' || v === 'no') return false;
  }
  return !!value;
}

function truncateRef(ref) {
  return String(ref || `ref-${Date.now()}`)
    .replace(/[^a-zA-Z0-9_-]/g, '-')
    .slice(0, 45);
}

function guessContentType(fileName) {
  const lower = String(fileName || '').toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.bmp')) return 'image/bmp';
  return 'image/jpeg';
}

function mapHttpError(error, fallback) {
  const data = error.response?.data;
  const msg =
    (typeof data === 'object' && (data.message || data.msg || data.error)) ||
    error.message ||
    fallback;
  const err = new Error(String(msg));
  err.code = data?.http_status_code || data?.code || 'DIGITAP_FACE_HTTP';
  err.status = error.response?.status || data?.http_status_code;
  err.digitap = data;
  return err;
}

async function postMultipart(path, formData) {
  assertLiveReady();
  return faceCircuit.execute(async () => {
    try {
      const response = await httpClient.post(`${apiBase()}${path}`, formData, {
        headers: {
          ...formData.getHeaders(),
          Authorization: basicAuthHeader(),
          accept: 'application/json',
        },
        maxContentLength: Infinity,
        maxBodyLength: Infinity,
        validateStatus: (s) => s >= 200 && s < 600,
      });
      const data = response.data || {};
      if (
        response.status >= 400 ||
        String(data.status || '').toLowerCase() === 'failure' ||
        (data.http_status_code && Number(data.http_status_code) >= 400)
      ) {
        throw Object.assign(new Error(data.message || `HTTP ${response.status}`), {
          code: data.http_status_code || data.code || 'DIGITAP_FACE_API',
          status: response.status,
          digitap: data,
        });
      }
      return data;
    } catch (error) {
      if (error.code && error.digitap) throw error;
      throw mapHttpError(error, 'Digitap Face API failed');
    }
  });
}

/**
 * POST /fmfl/v4/face-liveness
 */
async function checkLiveness({ imageBuffer, fileName = 'selfie.jpg', clientRefNum } = {}) {
  if (!imageBuffer || !Buffer.isBuffer(imageBuffer)) {
    const err = new Error('Selfie image buffer is required for Digitap liveness');
    err.code = 'DIGITAP_FACE_INPUT';
    throw err;
  }

  const formData = new FormData();
  formData.append('input_image', imageBuffer, {
    filename: fileName,
    contentType: guessContentType(fileName),
  });
  formData.append('client_ref_num', truncateRef(clientRefNum));

  const data = await postMultipart('/fmfl/v4/face-liveness', formData);
  const result = data.result || {};
  const isLive = coerceBool(result.is_live);
  const livenessConfidence = result.liveness_confidence;
  const livenessScore = toPercentScore(livenessConfidence);

  return {
    is_live: isLive,
    liveness_result: isLive ? 'PASS' : 'FAIL',
    liveness_score: livenessScore,
    liveness_confidence: livenessConfidence,
    person_image_correctly_identified: coerceBool(result.person_image_correctly_identified),
    multiple_face_detected: coerceBool(result.multiple_face_detected),
    eye_closed: coerceBool(result.eye_closed),
    is_person_image_blurry: coerceBool(result.is_person_image_blurry),
    has_mask: coerceBool(result.has_mask),
    is_face_aligned: result.is_face_aligned == null ? null : coerceBool(result.is_face_aligned),
    is_low_light_image: coerceBool(result.is_low_light_image),
    is_face_occluded: coerceBool(result.is_face_occluded),
    message: data.message || (isLive ? 'Liveness Check Passed' : 'Liveness Check Failed'),
    req_id: data.req_id || data.req_Id || null,
    client_ref_num: data.client_ref_num || null,
    raw: data,
  };
}

/**
 * POST /fmfl/v4/face-match
 * selfie = input_image1, Aadhaar/card = input_image2
 */
async function faceMatch({
  selfieBuffer,
  selfieName = 'selfie.jpg',
  cardBuffer,
  cardName = 'reference.jpg',
  clientRefNum,
} = {}) {
  if (!selfieBuffer || !cardBuffer) {
    const err = new Error('Selfie and reference image buffers are required for Digitap face match');
    err.code = 'DIGITAP_FACE_INPUT';
    throw err;
  }

  const formData = new FormData();
  formData.append('input_image1', selfieBuffer, {
    filename: selfieName,
    contentType: guessContentType(selfieName),
  });
  formData.append('input_image2', cardBuffer, {
    filename: cardName,
    contentType: guessContentType(cardName),
  });
  formData.append('client_ref_num', truncateRef(clientRefNum));

  const data = await postMultipart('/fmfl/v4/face-match', formData);
  const result = data.result || {};
  const isSameFace = coerceBool(result.is_same_face);
  const sameFaceConfidence = result.same_face_confidence;
  const matchScore = toPercentScore(sameFaceConfidence);

  return {
    is_match: isSameFace,
    match_score: matchScore,
    match_result: isSameFace ? 'matched' : 'not_matched',
    same_face_confidence: sameFaceConfidence,
    is_person_image_blurry: coerceBool(result.is_person_image_blurry),
    is_card_image_blurry: coerceBool(result.is_card_image_blurry),
    person_image_correctly_identified: coerceBool(result.person_image_correctly_identified),
    card_image_correctly_identified: coerceBool(result.card_image_correctly_identified),
    message: data.message || (isSameFace ? 'Face Match Successful' : 'Face Match Failed'),
    req_id: data.req_id || data.req_Id || null,
    client_ref_num: data.client_ref_num || null,
    raw: data,
  };
}

module.exports = {
  checkLiveness,
  faceMatch,
  assertLiveReady,
  toPercentScore,
  apiBase,
  clientId,
};
