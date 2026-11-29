/**
 * Vio CIBIL report service — staff-triggered pull, separate from Digitap CRIF.
 */
const db = require('../../config/database');
const TABLES = require('../../config/tables');
const config = require('../../config/dotenvConfig');
const { loadApplicantBundle } = require('./digitapCreditAnalyticsService');
const { mapVioCibilReport } = require('./vioCibilMapper');
const vioClient = require('../vio/vioClient');

function isoDob(value) {
  if (!value) return null;
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString().slice(0, 10);
  }
  const s = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const dmy = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
  if (dmy) {
    return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
  }
  const d = new Date(s);
  if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10);
  return null;
}

function fullNameFromPayload(payloadBase) {
  const first = String(payloadBase?.first_name || '').trim();
  const last = String(payloadBase?.last_name || '').trim();
  return [first, last].filter(Boolean).join(' ').trim() || null;
}

async function buildIdentityInput({ userId, referenceId }) {
  const { payloadBase } = await loadApplicantBundle(userId);
  const name = fullNameFromPayload(payloadBase);
  const pan = payloadBase.pan || null;
  const mobile = payloadBase.mobile_no || null;
  const dateOfBirth = isoDob(payloadBase.date_of_birth);
  const gender = payloadBase.gender;

  return {
    referenceId,
    name,
    pan,
    mobile,
    dateOfBirth,
    gender,
  };
}

function parseJsonField(value) {
  if (value == null) return null;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function isSparseParsed(parsed, score) {
  if (score != null) return false;
  if (!parsed || typeof parsed !== 'object') return true;
  const tradelines = Array.isArray(parsed.tradelines) ? parsed.tradelines : [];
  const enquiries = Array.isArray(parsed.enquiries) ? parsed.enquiries : [];
  return !parsed.borrower && tradelines.length === 0 && enquiries.length === 0 && !parsed.htmlUrl;
}

/**
 * Detect pre-fix TrueLink mapping: Type blank, Status "[object Object]", ownership raw code.
 * Used to auto-rebuild from raw_json after mapper upgrades.
 */
function parsedNeedsRemap(parsed) {
  const tradelines = Array.isArray(parsed?.tradelines) ? parsed.tradelines : [];
  if (!tradelines.length) return false;
  const sample = tradelines.slice(0, 8);
  return sample.some((t) => {
    if (!t || typeof t !== 'object') return true;
    const status = t.status;
    if (status != null && typeof status === 'object') return true;
    if (typeof status === 'string' && /object Object/i.test(status)) return true;
    if (!t.accountType && !t.accountTypeCode) return true;
    return false;
  });
}

function toApiShape(row, { canRebuild = false, rebuilt = false } = {}) {
  if (!row) return null;
  const parsed = parseJsonField(row.parsed_json);

  return {
    id: row.id,
    userId: row.user_id,
    applicationId: row.loan_application_id,
    referenceId: row.reference_id,
    checkId: row.vio_check_id,
    status: row.status,
    score: row.cibil_score,
    scoreName: parsed?.scoreName || null,
    htmlUrl: row.html_url,
    message: row.provider_message || parsed?.message || null,
    error: row.error_message || null,
    borrower: parsed?.borrower || null,
    tradelines: parsed?.tradelines || [],
    enquiries: parsed?.enquiries || [],
    summary: parsed?.summary || null,
    scoreFactors: parsed?.borrower?.scoreFactors || [],
    fetchedAt: row.created_at,
    updatedAt: row.updated_at,
    canRebuild: Boolean(canRebuild),
    rebuilt: Boolean(rebuilt),
  };
}

async function loadLatestRow(userId, applicationId, { includeRaw = false } = {}) {
  const cols = includeRaw
    ? `id, user_id, loan_application_id, reference_id, vio_check_id, status,
       cibil_score, html_url, provider_message, error_message, raw_json, parsed_json,
       created_at, updated_at`
    : `id, user_id, loan_application_id, reference_id, vio_check_id, status,
       cibil_score, html_url, provider_message, error_message, parsed_json,
       created_at, updated_at`;
  return db.query(
    `SELECT ${cols}
     FROM ${TABLES.VIO_CIBIL_REPORTS}
     WHERE user_id = ? AND loan_application_id = ?
     ORDER BY id DESC
     LIMIT 1`,
    [userId, applicationId]
  );
}

/**
 * Re-map an existing row from stored raw_json (no Vio API call / no charge).
 */
async function rebuildFromStoredRaw(userId, applicationId) {
  const row = await loadLatestRow(userId, applicationId, { includeRaw: true });
  if (!row) {
    const err = new Error('No stored CIBIL report to rebuild');
    err.code = 'VIO_CIBIL_NO_STORED';
    throw err;
  }
  const raw = parseJsonField(row.raw_json);
  if (!raw) {
    const err = new Error('Stored CIBIL report has no raw payload to rebuild from');
    err.code = 'VIO_CIBIL_NO_RAW';
    throw err;
  }

  const parsed = mapVioCibilReport(raw);
  if (isSparseParsed(parsed, parsed.score)) {
    const err = new Error(
      'Could not extract CIBIL fields from stored raw payload — a live Re-fetch may still be needed'
    );
    err.code = 'VIO_CIBIL_REBUILD_EMPTY';
    throw err;
  }

  await db.update(
    TABLES.VIO_CIBIL_REPORTS,
    {
      cibil_score: parsed.score,
      html_url: parsed.htmlUrl || row.html_url || null,
      provider_message: parsed.message || row.provider_message || null,
      error_message: null,
      status: row.status === 'failed' ? 'completed' : row.status || 'completed',
      parsed_json: JSON.stringify(parsed),
    },
    'id = ?',
    [row.id]
  );

  console.info(
    `[VioCIBIL] rebuilt report id=${row.id} app=${applicationId} check=${row.vio_check_id || 'n/a'} score=${parsed.score ?? 'n/a'} (no Vio call)`
  );

  const updated = await getReportById(row.id);
  return updated ? { ...updated, rebuilt: true, canRebuild: false } : updated;
}

async function getLatestReport(userId, applicationId, { autoRebuild = true } = {}) {
  const row = await loadLatestRow(userId, applicationId, { includeRaw: true });
  if (!row) return null;

  const parsed = parseJsonField(row.parsed_json);
  const raw = parseJsonField(row.raw_json);
  const sparse = isSparseParsed(parsed, row.cibil_score);
  const staleMapping = Boolean(raw) && parsedNeedsRemap(parsed);
  // Offer no-charge rebuild whenever raw is stored (mapper upgrades, blank Type, etc.).
  const canRebuild = Boolean(raw);
  const shouldAutoRebuild = Boolean(raw) && (sparse || staleMapping);

  if (autoRebuild && shouldAutoRebuild) {
    try {
      return await rebuildFromStoredRaw(userId, applicationId);
    } catch (err) {
      console.warn(`[VioCIBIL] auto-rebuild skipped: ${err.code || ''} ${err.message}`);
      return toApiShape(row, { canRebuild: true });
    }
  }

  return toApiShape(row, { canRebuild });
}

async function persistReport({
  userId,
  applicationId,
  referenceId,
  checkId,
  status,
  score,
  htmlUrl,
  providerMessage,
  errorMessage,
  raw,
  parsed,
}) {
  const insertResult = await db.insert(TABLES.VIO_CIBIL_REPORTS, {
    user_id: userId,
    loan_application_id: applicationId,
    reference_id: referenceId || null,
    vio_check_id: checkId || null,
    status,
    cibil_score: score,
    html_url: htmlUrl || null,
    provider_message: providerMessage || null,
    error_message: errorMessage || null,
    raw_json: raw ? JSON.stringify(raw) : null,
    parsed_json: parsed ? JSON.stringify(parsed) : null,
  });
  if (insertResult?.insertId) {
    return getReportById(insertResult.insertId);
  }
  return getLatestReport(userId, applicationId);
}

async function getReportById(id) {
  const row = await db.query(
    `SELECT id, user_id, loan_application_id, reference_id, vio_check_id, status,
            cibil_score, html_url, provider_message, error_message, parsed_json,
            created_at, updated_at
     FROM ${TABLES.VIO_CIBIL_REPORTS}
     WHERE id = ?
     LIMIT 1`,
    [id]
  );
  return toApiShape(row, { canRebuild: false });
}

/**
 * Pull a fresh CIBIL report from Vio and persist it.
 */
async function fetchAndStoreReport({ userId, applicationId, referenceId }) {
  if (!userId) throw new Error('Missing userId for Vio CIBIL fetch');
  if (!applicationId) throw new Error('Missing applicationId for Vio CIBIL fetch');
  if (!config.vioApiKey) {
    const err = new Error('Vio API key missing. Set VIO_API_KEY.');
    err.code = 'VIO_CONFIG';
    throw err;
  }

  const input = await buildIdentityInput({
    userId,
    referenceId: referenceId || String(applicationId),
  });

  // Validate before billing the provider
  vioClient.buildCibilPayload(input);

  let result;
  try {
    result = await vioClient.runCibilCheck(input);
  } catch (err) {
    await persistReport({
      userId,
      applicationId,
      referenceId: input.referenceId,
      checkId: err.checkId || null,
      status: 'failed',
      score: null,
      htmlUrl: null,
      providerMessage: null,
      errorMessage: String(err.message || 'Vio CIBIL failed').slice(0, 1000),
      raw: err.response || null,
      parsed: null,
    }).catch(() => {});
    throw err;
  }

  const parsed = mapVioCibilReport(result);
  return persistReport({
    userId,
    applicationId,
    referenceId: result.referenceId || input.referenceId,
    checkId: result.checkId,
    status: 'completed',
    score: parsed.score,
    htmlUrl: parsed.htmlUrl,
    providerMessage: parsed.message,
    errorMessage: null,
    raw: result.raw || result,
    parsed,
  });
}

module.exports = {
  buildIdentityInput,
  fetchAndStoreReport,
  rebuildFromStoredRaw,
  getLatestReport,
  getReportById,
  toApiShape,
  isSparseParsed,
  parsedNeedsRemap,
  isoDob,
  fullNameFromPayload,
};
