/**
 * Digitap Credit Analytics (CRIF) — API Doc v1.1
 * POST /credit_analytics/v2/cf, prefill_lookup, report_type=0 (JSON). No OTP.
 */
const crypto = require('crypto');
const axios = require('axios');
const { URL } = require('url');
const db = require('../../config/database');
const TABLES = require('../../config/tables');
const config = require('../../config/dotenvConfig');
const distributedLock = require('../../utils/infra/distributedLock');
const s3Service = require('../infra/s3Service');
const digitapClient = require('../digitap/digitapClient');
const { isRepeatApplication } = require('./repeatApplication');
const { mapDigitapCrifResponse } = require('../../modules/credit-decision/integrations/digitapCrifMapper');
const {
  isoDob,
  formatDigitapDobForApi,
  formatDigitapGenderForApi,
  formatDigitapStateForApi,
  formatDigitapCityForApi,
  sanitizeDigitapAddress,
  buildDigitapCrifBody,
  demographicsFromAadhaarKyc,
  splitIdentityName,
  normalizeIdentityName,
  normalizePan,
  collectBureauPans,
  isBureauPanMismatch,
  reportPanCompatible,
  parsePanCrXml,
  buildIdentityVariants,
  buildRequestSnapshot,
} = require('./digitapCrifPayload');

const PROVIDER = 'crif_credgenx';

const CIBIL_SUMMARY_SELECT = `
  id, user_id, loan_application_id, cibil_score, score_date, total_accounts,
  active_accounts, closed_accounts, overdue_accounts_count, hard_inquiries_6months,
  hard_inquiries_12months, days_past_due, total_overdue_amount, provider,
  provider_result_code, report_date, created_at, pdf_storage_key, verification_status,
  tradelines_json
`;

function slimTradelinesForStorage(tradelines) {
  return (Array.isArray(tradelines) ? tradelines : []).map((t) => ({
    account_type: t.account_type,
    status: t.status,
    sanctioned_amount: t.sanctioned_amount,
    current_balance: t.current_balance,
    overdue_amount: t.overdue_amount,
    dpd: t.dpd,
    secured: t.secured,
    open_date: t.open_date,
    installment_amt: t.installment_amt,
    obligation: t.obligation,
  }));
}

function parseTradelinesJson(value) {
  if (!value) return [];
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value) : value;
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** Cap + strip identity variations for Fraud / slim column (no addresses wall). */
function slimIdentityVariationsForStorage(identity, { maxPerList = 40, includeAddresses = false } = {}) {
  if (!identity || typeof identity !== 'object') return null;
  const pick = (items, max = maxPerList) => {
    const out = [];
    for (const item of Array.isArray(items) ? items : []) {
      const value = item?.value ?? item;
      if (value == null || String(value).trim() === '') continue;
      out.push({
        value: String(value).trim(),
        reported_date: item?.reported_date ? String(item.reported_date) : null,
      });
      if (out.length >= max) break;
    }
    return out;
  };
  const slim = {
    names: pick(identity.names),
    phones: pick(identity.phones),
    emails: pick(identity.emails),
    pans: pick(identity.pans),
    dobs: pick(identity.dobs),
    voterIds: pick(identity.voterIds, 20),
    employers: pick(identity.employers, 20),
  };
  if (includeAddresses) {
    slim.addresses = pick(identity.addresses, 10);
  }
  const hasAny = Object.values(slim).some((list) => Array.isArray(list) && list.length > 0);
  return hasAny ? slim : null;
}

/** Bureau PANs from a mapped Digitap 101 (identity variations + request-segment consumer). */
function extractBureauPansFromMapped(mapped, creditReport = null) {
  const pans = collectBureauPans(mapped?.identity_variations?.pans);
  if (mapped?.raw_report_json) {
    try {
      const consumer = extractConsumerInfo(
        mapped.raw_report_json,
        creditReport || null,
        mapped.identity_variations
      );
      if (consumer?.pan) pans.push(...collectBureauPans(consumer.pan));
    } catch {
      /* ignore parse errors — variations alone may still be enough */
    }
  }
  return [...new Set(pans)];
}

/** Bureau PANs from a stored tbl_cibil_reports row. */
function extractBureauPansFromRow(row) {
  if (!row) return [];
  const iv = parseIdentityVariationsJson(row.identity_variations_json);
  const pans = collectBureauPans(iv?.pans);
  if (pans.length) return pans;
  // Older rows may only have PAN inside raw_report_json
  if (row.raw_report_json) {
    try {
      const raw =
        typeof row.raw_report_json === 'string'
          ? JSON.parse(row.raw_report_json)
          : row.raw_report_json;
      const consumer = extractConsumerInfo(raw, null, iv);
      return collectBureauPans(consumer?.pan, iv?.pans);
    } catch {
      return pans;
    }
  }
  return pans;
}

async function loadApplicantPan(userId) {
  const profile = await db.select(TABLES.USER_PROFILES, 'pancard', 'user_id = ?', [userId]);
  const panRow = await db.query(
    `SELECT pan_number FROM ${TABLES.PAN_VERIFICATIONS} WHERE user_id = ? ORDER BY id DESC LIMIT 1`,
    [userId]
  );
  return normalizePan(profile?.pancard || panRow?.pan_number);
}

/**
 * @param {object|null} row
 * @param {string|null} applicantPan
 * @param {{ requireKnown?: boolean }} opts — requireKnown=true for reuse (skip unknown)
 */
function rowMatchesApplicantPan(row, applicantPan, opts = {}) {
  return reportPanCompatible(applicantPan, extractBureauPansFromRow(row), opts);
}

function parseIdentityVariationsJson(value) {
  if (!value) return null;
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value) : value;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return slimIdentityVariationsForStorage(parsed) || parsed;
  } catch {
    return null;
  }
}

async function loadLegacyIdentityVariationsFromRaw(reportId) {
  const legacy = await db.query(
    `SELECT raw_report_json FROM ${TABLES.CIBIL_REPORTS} WHERE id = ? LIMIT 1`,
    [reportId]
  );
  if (!legacy?.raw_report_json) return null;
  try {
    const raw =
      typeof legacy.raw_report_json === 'string'
        ? JSON.parse(legacy.raw_report_json)
        : legacy.raw_report_json;
    const mapped = mapDigitapCrifResponse(raw || {});
    return slimIdentityVariationsForStorage(mapped?.mapped?.identity_variations);
  } catch {
    return null;
  }
}

async function loadLegacyTradelinesFromRaw(reportId) {
  const legacy = await db.query(
    `SELECT raw_report_json FROM ${TABLES.CIBIL_REPORTS} WHERE id = ? LIMIT 1`,
    [reportId]
  );
  if (!legacy?.raw_report_json) return [];
  try {
    const raw =
      typeof legacy.raw_report_json === 'string'
        ? JSON.parse(legacy.raw_report_json)
        : legacy.raw_report_json;
    const mapped = mapDigitapCrifResponse(raw || {});
    return slimTradelinesForStorage(mapped.tradelines);
  } catch {
    return [];
  }
}

function normalizeMobile(mobile) {
  const digits = String(mobile || '').replace(/\D/g, '');
  if (digits.length >= 10) return digits.slice(-10);
  return digits;
}

const splitName = splitIdentityName;

function isPanRowVerified(panRow) {
  if (!panRow) return false;
  return (
    String(panRow.status || '').toLowerCase() === 'valid' ||
    String(panRow.wf_status || '').toUpperCase() === 'VERIFIED'
  );
}

const PAN_DOC_CACHE_MAX = 500;
const panDocIdentityCache = new Map();

function findPanDocKey(ekyc) {
  if (!ekyc?.verification_response) return null;
  let resp = ekyc.verification_response;
  try {
    if (typeof resp === 'string') resp = JSON.parse(resp);
  } catch {
    return null;
  }
  const docs = Array.isArray(resp?.storedDocs) ? resp.storedDocs : [];
  const doc = docs.find((d) => {
    const type = String(d?.docType || '').toUpperCase();
    const ext = String(d?.docExtension || '').toLowerCase();
    return type.includes('PAN') && ext === 'xml' && (d.s3Key || d.s3Url);
  });
  return doc ? doc.s3Key || doc.s3Url : null;
}

/** Income Tax name + DOB from the DigiLocker PANCR XML in S3 (the identity the bureau files under). */
async function loadPanDocIdentity(ekyc) {
  const key = findPanDocKey(ekyc);
  if (!key) return null;
  if (panDocIdentityCache.has(key)) return panDocIdentityCache.get(key);
  let identity = null;
  try {
    const buffer = await Promise.race([
      s3Service.getObjectBuffer(key),
      new Promise((_, reject) => setTimeout(() => reject(new Error('PANCR read timeout')), 5000)),
    ]);
    identity = parsePanCrXml(Buffer.isBuffer(buffer) ? buffer.toString('utf8') : String(buffer || ''));
  } catch (err) {
    console.warn(`[DigitapCRIF] PANCR XML read failed: ${err.message}`);
    return null;
  }
  if (panDocIdentityCache.size >= PAN_DOC_CACHE_MAX) {
    panDocIdentityCache.delete(panDocIdentityCache.keys().next().value);
  }
  panDocIdentityCache.set(key, identity);
  return identity;
}

function uniqueValues(values, normalize) {
  const seen = new Set();
  const out = [];
  for (const v of values) {
    if (v == null || v === '') continue;
    const key = normalize(v);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(v);
  }
  return out;
}

function mapGender(g) {
  const v = String(g || '').toLowerCase();
  if (v === 'm' || v === 'male') return 'male';
  if (v === 'f' || v === 'female') return 'female';
  if (v === 'o' || v === 'other') return 'other';
  return null;
}

async function loadApplicantBundle(userId) {
  const user = await db.select(TABLES.USERS, 'id, mobile, email, is_mobile_verified', 'id = ?', [userId]);
  const profile = await db.select(TABLES.USER_PROFILES, '*', 'user_id = ?', [userId]);
  const panRow = await db.query(
    `SELECT * FROM ${TABLES.PAN_VERIFICATIONS} WHERE user_id = ? ORDER BY id DESC LIMIT 1`,
    [userId]
  );
  const ekyc = await db.query(
    `SELECT * FROM ${TABLES.EKYC_VERIFICATIONS} WHERE user_id = ? ORDER BY id DESC LIMIT 1`,
    [userId]
  );

  const pan =
    (profile?.pancard || panRow?.pan_number || '').toString().toUpperCase().replace(/\s+/g, '') ||
    null;

  // The bureau files a customer under the Income Tax PAN identity, so it goes first:
  // DigiLocker PANCR XML → verified PAN row → profile → Aadhaar.
  const panDoc = await loadPanDocIdentity(ekyc);
  const panDocUsable = panDoc && (!panDoc.pan || !pan || panDoc.pan === pan) ? panDoc : null;
  const panVerified = isPanRowVerified(panRow);

  const nameCandidates = [
    panDocUsable?.name,
    panVerified ? panRow?.full_name : null,
    profile?.full_name,
    panRow?.full_name,
    ekyc?.aadhaar_name,
    ekyc?.full_name,
  ];
  const names = uniqueValues(nameCandidates, normalizeIdentityName);
  const fullName = names[0] || null;
  const nameSource = !fullName
    ? null
    : fullName === panDocUsable?.name
      ? 'pan_document'
      : panVerified && fullName === panRow?.full_name
        ? 'pan_verification'
        : 'profile';
  const { first_name, last_name } = splitName(fullName);

  const dobs = uniqueValues(
    [panDocUsable?.dob, panVerified ? panRow?.dob : null, profile?.dob, panRow?.dob, ekyc?.aadhaar_dob].map(
      (d) => isoDob(d)
    ),
    (d) => d
  );
  const dob = dobs[0] || null;

  // Fallback chain: tbl_users.mobile → tbl_user_profiles.mobile
  const mobile = normalizeMobile(user?.mobile || profile?.mobile);
  const mobiles = uniqueValues([user?.mobile, profile?.mobile].map(normalizeMobile), (m) => m);
  const gender = mapGender(profile?.gender || ekyc?.aadhaar_gender);
  const email =
    profile?.personal_email || profile?.email || user?.email || `user${userId}@lendigo.local`;

  const fromKyc = demographicsFromAadhaarKyc(ekyc?.aadhaar_address);

  const address =
    fromKyc?.address ||
    [
      profile?.address_line1 || ekyc?.address_line1,
      profile?.address_line2 || ekyc?.address_line2,
      profile?.address || ekyc?.full_address,
    ]
      .filter(Boolean)
      .join(', ')
      .trim() || null;

  const city = fromKyc?.city || profile?.city || ekyc?.city || null;
  const state = fromKyc?.state || profile?.state || ekyc?.state || null;
  const pincode =
    fromKyc?.pincode || String(profile?.pincode || ekyc?.pincode || '').replace(/\D/g, '') || null;

  return {
    user,
    profile,
    panRow,
    ekyc,
    identitySource: { name: nameSource, panDocument: Boolean(panDocUsable) },
    alternates: {
      names: names.slice(1),
      dobs: dobs.slice(1),
      mobiles: mobiles.filter((m) => m !== mobile),
    },
    payloadBase: {
      mobile_no: mobile,
      prefill_lookup: '0',
      first_name,
      last_name,
      pan,
      address,
      city,
      state,
      pincode,
      date_of_birth: dob,
      email,
      gender,
      report_type: '0',
    },
  };
}

function validateApplicant(payloadBase, user) {
  const missing = [];
  const req = [
    'mobile_no',
    'first_name',
    'last_name',
    'pan',
    'address',
    'city',
    'state',
    'pincode',
    'date_of_birth',
    'email',
    'gender',
  ];
  for (const k of req) {
    if (!payloadBase[k]) missing.push(k);
  }
  if (payloadBase.mobile_no && !/^[6-9]\d{9}$/.test(payloadBase.mobile_no)) {
    missing.push('mobile_no_format');
  }
  if (payloadBase.pan && !/^[A-Z]{5}\d{4}[A-Z]$/.test(payloadBase.pan)) {
    missing.push('pan_format');
  }
  // Mobile verification gate applies only to customer-self-initiated flows,
  // not admin/staff-triggered CRIF pulls. Do not block here.
  if (missing.length) {
    const err = new Error(`Digitap CRIF applicant incomplete: ${missing.join(', ')}`);
    err.code = 'DIGITAP_CRIF_VALIDATION';
    err.missing = missing;
    throw err;
  }
}

function buildClientRef(userId, applicationId) {
  // Digitap requires a unique client_ref_num per request (max 100 chars).
  // Date-only refs collide on retries the same day and can cause HTTP 400.
  const stamp = Date.now().toString(36);
  const rand = crypto.randomBytes(3).toString('hex');
  const base = `CRIF-${userId}-${applicationId || 0}-${stamp}${rand}`;
  return base.slice(0, 100);
}

async function findFreshReport(userId) {
  const maxAgeDays = config.digitapCibilMaxAgeDays || 30;
  const row = await db.query(
    `SELECT * FROM ${TABLES.CIBIL_REPORTS}
     WHERE user_id = ?
       AND provider = ?
       AND provider_result_code = 101
       AND created_at >= DATE_SUB(NOW(), INTERVAL ? DAY)
     ORDER BY id DESC
     LIMIT 1`,
    [userId, PROVIDER, maxAgeDays]
  );
  return row || null;
}

/** Any successful 101 for this user (cross-application), used when age-window miss. */
async function findAnyHit101(userId) {
  const row = await db.query(
    `SELECT * FROM ${TABLES.CIBIL_REPORTS}
     WHERE user_id = ?
       AND provider = ?
       AND provider_result_code = 101
     ORDER BY id DESC
     LIMIT 1`,
    [userId, PROVIDER]
  );
  return row || null;
}

/** Successful CRIF already stored for this application (once-per-app reuse). */
async function findReportForApplication(userId, applicationId) {
  if (!applicationId) return null;
  const row = await db.query(
    `SELECT * FROM ${TABLES.CIBIL_REPORTS}
     WHERE user_id = ?
       AND loan_application_id = ?
       AND provider = ?
       AND provider_result_code = 101
     ORDER BY id DESC
     LIMIT 1`,
    [userId, applicationId, PROVIDER]
  );
  return row || null;
}

async function findReusableReport(userId, applicationId = null) {
  const applicantPan = await loadApplicantPan(userId);
  const forApp = await findReportForApplication(userId, applicationId);
  // App-scoped 101 only if bureau PAN matches applicant (or identity unknown on display rules —
  // reuse requires a known match so a poisoned row cannot stick to this LAN forever).
  if (forApp && rowMatchesApplicantPan(forApp, applicantPan, { requireKnown: true })) {
    return forApp;
  }
  if (forApp) {
    console.warn(
      `[DigitapCRIF] Skipping app-scoped report id=${forApp.id} — bureau PAN incompatible with applicant (reuse blocked)`
    );
  }
  // Reloan: the earlier loan's report is stale by definition — pull fresh for this application
  if (applicationId && (await isRepeatApplication(applicationId))) return null;
  const fresh = await findFreshReport(userId);
  if (fresh && rowMatchesApplicantPan(fresh, applicantPan, { requireKnown: true })) {
    return fresh;
  }
  if (fresh) {
    console.warn(
      `[DigitapCRIF] Skipping fresh report id=${fresh.id} — bureau PAN incompatible with applicant`
    );
  }
  // Same applicant, older app already has a hit — do not bill Digitap again (only if PAN matches)
  const any = await findAnyHit101(userId);
  if (any && rowMatchesApplicantPan(any, applicantPan, { requireKnown: true })) {
    return any;
  }
  if (any) {
    console.warn(
      `[DigitapCRIF] Skipping historical 101 id=${any.id} — bureau PAN incompatible with applicant`
    );
  }
  return null;
}

function isAllowedPdfHost(urlString) {
  try {
    const host = new URL(urlString).hostname.toLowerCase();
    return (config.digitapPdfAllowedHosts || []).some(
      (allowed) => host === allowed.toLowerCase() || host.endsWith(`.${allowed.toLowerCase()}`)
    );
  } catch {
    return false;
  }
}

async function downloadAndStorePdf({ pdfUrl, userId, applicationId, clientRefNum }) {
  if (!pdfUrl) return { pdf_storage_key: null, pdf_checksum: null, pdf_stored_at: null };
  if (!isAllowedPdfHost(pdfUrl)) {
    const err = new Error('Digitap CRIF PDF host is not allowlisted');
    err.code = 'DIGITAP_PDF_HOST';
    throw err;
  }

  const response = await axios.get(pdfUrl, {
    responseType: 'arraybuffer',
    timeout: 45000,
    maxContentLength: config.digitapPdfMaxBytes,
    maxBodyLength: config.digitapPdfMaxBytes,
    validateStatus: (s) => s >= 200 && s < 300,
  });

  const contentType = String(response.headers['content-type'] || '').toLowerCase();
  const buffer = Buffer.from(response.data);
  if (buffer.length < 100 || buffer.length > config.digitapPdfMaxBytes) {
    const err = new Error('Digitap CRIF PDF size out of bounds');
    err.code = 'DIGITAP_PDF_SIZE';
    throw err;
  }
  if (!contentType.includes('pdf') && buffer.slice(0, 5).toString() !== '%PDF-') {
    const err = new Error('Digitap CRIF PDF content-type invalid');
    err.code = 'DIGITAP_PDF_TYPE';
    throw err;
  }

  const checksum = crypto.createHash('sha256').update(buffer).digest('hex');
  const uploaded = await s3Service.uploadBuffer(buffer, {
    userId,
    category: 'bureau-reports',
    originalName: `crif-${clientRefNum || userId}.pdf`,
    contentType: 'application/pdf',
    acl: 'private',
    cacheControl: 'private, max-age=0',
  });

  return {
    pdf_storage_key: uploaded.key,
    pdf_checksum: checksum,
    pdf_stored_at: new Date(),
    loan_application_id: applicationId || null,
  };
}

// null = unknown, false = migration 145 not applied (cleared on restart)
let requestSnapshotColumnAvailable = null;

async function persistMappedReport({ mapped, userId, applicationId, pdfMeta, requestSnapshot = null }) {
  const data = {
    user_id: userId,
    loan_application_id: applicationId || null,
    cibil_score: mapped.cibil_score,
    score_date: mapped.score_date,
    total_accounts: mapped.total_accounts,
    active_accounts: mapped.active_accounts,
    closed_accounts: mapped.closed_accounts,
    total_credit_limit: mapped.total_credit_limit,
    total_outstanding: mapped.total_outstanding,
    credit_utilization_percent: mapped.credit_utilization_percent,
    total_overdue_amount: mapped.total_overdue_amount,
    overdue_accounts_count: mapped.overdue_accounts_count,
    days_past_due: mapped.days_past_due,
    hard_inquiries_6months: mapped.hard_inquiries_6months,
    hard_inquiries_12months: mapped.hard_inquiries_12months,
    oldest_account_date: mapped.oldest_account_date,
    newest_account_date: mapped.newest_account_date,
    credit_history_length_months: mapped.credit_history_length_months,
    total_loans: mapped.total_loans,
    secured_loans: mapped.secured_loans,
    unsecured_loans: mapped.unsecured_loans,
    on_time_payments_percent: mapped.on_time_payments_percent,
    late_payments_count: mapped.late_payments_count,
    defaults_count: mapped.defaults_count,
    settlements_count: mapped.settlements_count,
    report_id: mapped.report_id,
    report_date: mapped.report_date,
    report_fetched_via: mapped.report_fetched_via,
    provider: mapped.provider,
    provider_result_code: mapped.provider_result_code,
    provider_request_id: mapped.provider_request_id,
    client_ref_num: mapped.client_ref_num,
    http_status: mapped.http_status,
    raw_report_json: JSON.stringify(mapped.raw_report_json),
    is_verified: mapped.is_verified,
    verification_status: mapped.verification_status,
    expires_at: mapped.expires_at,
    pdf_storage_key: pdfMeta?.pdf_storage_key || null,
    pdf_checksum: pdfMeta?.pdf_checksum || null,
    pdf_stored_at: pdfMeta?.pdf_stored_at || null,
    tradelines_json: JSON.stringify(slimTradelinesForStorage(mapped.tradelines)),
  };

  const slimIdentity = slimIdentityVariationsForStorage(mapped.identity_variations);
  if (slimIdentity) {
    data.identity_variations_json = JSON.stringify(slimIdentity);
  }

  // Optional columns that may exist historically
  if (mapped.inquiries_last_30_days != null) {
    data.inquiries_last_30_days = mapped.inquiries_last_30_days;
  }
  if (requestSnapshot && requestSnapshotColumnAvailable !== false) {
    data.request_snapshot_json = JSON.stringify(requestSnapshot);
  }

  // Columns added by later migrations — drop and retry if the migration has not run yet
  const optionalColumns = ['tradelines_json', 'identity_variations_json', 'request_snapshot_json'];
  for (;;) {
    try {
      const insertResult = await db.insert(TABLES.CIBIL_REPORTS, data);
      return { ...data, id: insertResult.insertId, tradelines: mapped.tradelines, requestSnapshot };
    } catch (err) {
      const msg = String(err.message || '');
      const missing = optionalColumns.find((c) => c in data && msg.includes(c));
      if (!missing) throw err;
      if (missing === 'request_snapshot_json') requestSnapshotColumnAvailable = false;
      delete data[missing];
    }
  }
}

function parseRequestSnapshot(value) {
  if (!value) return null;
  try {
    return typeof value === 'string' ? JSON.parse(value) : value;
  } catch {
    return null;
  }
}

/** Separate PK read so summary/detail queries keep working before migration 145 runs. */
async function loadRequestSnapshot(reportId) {
  if (!reportId || requestSnapshotColumnAvailable === false) return null;
  try {
    const row = await db.query(
      `SELECT request_snapshot_json FROM ${TABLES.CIBIL_REPORTS} WHERE id = ? LIMIT 1`,
      [reportId]
    );
    requestSnapshotColumnAvailable = true;
    return parseRequestSnapshot(row?.request_snapshot_json);
  } catch (err) {
    if (String(err.message || '').includes('request_snapshot_json')) {
      requestSnapshotColumnAvailable = false;
    }
    return null;
  }
}

/**
 * Guarded Digitap CRIF pull. Reuses fresh 101 reports. Never falls back to simulated scores in production.
 */
async function fetchCreditReport({ userId, applicationId = null, force = false, overrides = null } = {}) {
  if (!userId) throw new Error('Missing userId for Digitap CRIF fetch');

  if (!force) {
    const fresh = await findReusableReport(userId, applicationId);
    if (fresh) {
      console.info(
        `[DigitapCRIF] Reusing stored 101 id=${fresh.id} app=${fresh.loan_application_id ?? 'n/a'} score=${fresh.cibil_score ?? 'n/a'} (skip live pull)`
      );
      return { ...fresh, reused: true, tradelines: [] };
    }
  }

  return distributedLock.coalesce(`digitap:crif:${userId}`, async () => {
    if (!force) {
      const fresh = await findReusableReport(userId, applicationId);
      if (fresh) {
        console.info(
          `[DigitapCRIF] Reusing stored 101 id=${fresh.id} app=${fresh.loan_application_id ?? 'n/a'} score=${fresh.cibil_score ?? 'n/a'} (skip live pull)`
        );
        return { ...fresh, reused: true, tradelines: [] };
      }
    } else {
      console.info(`[DigitapCRIF] force=true — skipping reuse for user=${userId} app=${applicationId || 0}`);
    }

    digitapClient.assertCreditLiveReady();

    const {
      user,
      payloadBase: basePayload,
      alternates,
      identitySource,
    } = await loadApplicantBundle(userId);
    // Staff-supplied overrides fill in any missing fields (e.g. DOB entered via dialog)
    const payloadBase = overrides ? { ...basePayload, ...overrides } : basePayload;
    validateApplicant(payloadBase, user);

    // Strip Experian-only / internal keys that must never reach Digitap CRIF
    const cleanPayload = { ...payloadBase };
    delete cleanPayload.otp;
    delete cleanPayload.name_lookup;

    // Staff overrides are sent exactly as entered — no identity guessing on top of them.
    const retryEnabled = config.digitapCrifNtcRetryEnabled !== false && !overrides;
    const variants = buildIdentityVariants(
      cleanPayload,
      retryEnabled ? alternates : {},
      retryEnabled ? config.digitapCrifNtcMaxRetries ?? 2 : 0
    );

    const attempts = [];
    let final = null;
    for (let i = 0; i < variants.length; i += 1) {
      const variant = variants[i];
      const clientRefNum = buildClientRef(userId, applicationId);
      const body = buildDigitapCrifBody({ payloadBase: variant.payload, clientRefNum });

      console.info(
        `[DigitapCRIF] Calling /credit_analytics/v2/cf ref=${clientRefNum} attempt=${i + 1}/${variants.length} variant=${variant.label} mobile=***${String(body.mobile_no || '').slice(-4)} prefill=${body.prefill_lookup}`
      );
      try {
        const safeBody = {
          ...body,
          pan: body.pan ? `${String(body.pan).slice(0, 2)}******${String(body.pan).slice(-2)}` : null,
        };
        console.info(`[DigitapCRIF] Request body keys=${Object.keys(body).join(',')} payload=${JSON.stringify(safeBody)}`);
      } catch (_) {
        /* ignore */
      }

      let response;
      try {
        response = await digitapClient.postCrif('/credit_analytics/v2/cf', body);
      } catch (err) {
        // A failed retry must not discard the 102 already received.
        if (!final) throw err;
        console.warn(
          `[DigitapCRIF] Retry attempt ${i + 1} (${variant.label}) failed: ${err.code || ''} ${err.message}; keeping earlier 102`
        );
        attempts.push({
          variant: variant.label,
          changed: variant.changed,
          resultCode: null,
          error: String(err.message || err.code || 'error').slice(0, 120),
          clientRefNum,
          sent: buildRequestSnapshot(body),
        });
        break;
      }

      const { httpStatus, data } = response;
      const bundle = mapDigitapCrifResponse(data, {
        httpStatus,
        clientRefNum,
        providerRequestId: data?.request_id || data?.requestId || null,
      });
      attempts.push({
        variant: variant.label,
        changed: variant.changed,
        resultCode: bundle.resultCode ?? null,
        requestId: data?.request_id || data?.requestId || null,
        clientRefNum,
        sent: buildRequestSnapshot(body),
      });
      final = { body, clientRefNum, bundle };
      if (bundle.resultCode !== 102) break;
      if (i + 1 < variants.length) {
        console.info(
          `[DigitapCRIF] 102 no record (not billable) — retrying with ${variants[i + 1].label} ref=${clientRefNum}`
        );
      }
    }

    const { clientRefNum, bundle: mappedBundle } = final;
    const requestSnapshot = {
      sent: buildRequestSnapshot(final.body),
      identitySource: identitySource || null,
      overrides: Boolean(overrides),
      attempts,
    };

    const { mapped, resultCode, resultPdfUrl, hasResultJson, hasResultPdf } = mappedBundle;

    if (resultCode === 101) {
      // Fail closed only when JSON is missing/unusable. DEMO (and some doc cases)
      // may omit result_pdf — still accept complete JSON and skip S3 PDF storage.
      if (!hasResultJson) {
        const err = new Error(
          'Digitap CRIF result_code 101 missing usable result_json. Failing closed without a second billable pull.'
        );
        err.code = 'DIGITAP_CRIF_INCOMPLETE_101';
        err.resultCode = 101;
        await persistMappedReport({
          mapped: {
            ...mapped,
            cibil_score: null,
            is_verified: 0,
            verification_status: 'incomplete_payload',
            // Not a usable 101 — every reuse query keys on provider_result_code = 101
            provider_result_code: null,
          },
          userId,
          applicationId,
          pdfMeta: null,
          requestSnapshot,
        });
        throw err;
      }

      // Quarantine another subscriber's file (common after alternate_mobile NTC retries)
      const sentPan = final.body?.pan;
      const bureauPans = extractBureauPansFromMapped(mapped, mappedBundle.creditReport);
      if (isBureauPanMismatch(sentPan, bureauPans)) {
        console.warn(
          `[DigitapCRIF] Identity mismatch ref=${clientRefNum} sentPan=${String(sentPan || '').slice(0, 2)}****** bureauPans=${bureauPans.map((p) => `${p.slice(0, 2)}******${p.slice(-2)}`).join(',') || 'none'}`
        );
        await persistMappedReport({
          mapped: {
            ...mapped,
            is_verified: 0,
            verification_status: 'identity_mismatch',
            // Not a reusable 101 — blocks findReusableReport / admin 101 lookups
            provider_result_code: null,
          },
          userId,
          applicationId,
          pdfMeta: null,
          requestSnapshot,
        });
        const err = new Error(
          'Digitap CRIF identity mismatch: bureau PAN does not match applicant PAN. Failing closed without reusing this file.'
        );
        err.code = 'DIGITAP_CRIF_IDENTITY_MISMATCH';
        err.resultCode = 101;
        err.bureauPans = bureauPans;
        throw err;
      }

      let pdfMeta = null;
      if (hasResultPdf && resultPdfUrl) {
        try {
          pdfMeta = await downloadAndStorePdf({
            pdfUrl: resultPdfUrl,
            userId,
            applicationId,
            clientRefNum,
          });
        } catch (pdfErr) {
          console.error('[DigitapCRIF] PDF store failed (continuing with JSON):', pdfErr.code || pdfErr.message);
          // Do not abort a successful 101 JSON pull solely because PDF download failed.
          pdfMeta = null;
        }
      }

      return persistMappedReport({ mapped, userId, applicationId, pdfMeta, requestSnapshot });
    }

    // 102 / 103 — persist and return without PDF requirement
    const stored = await persistMappedReport({
      mapped,
      userId,
      applicationId,
      pdfMeta: null,
      requestSnapshot,
    });
    stored.resultCode = resultCode;
    return stored;
  });
}

function sumTradelineOverdue(tradelines) {
  if (!Array.isArray(tradelines) || tradelines.length === 0) return null;
  const withAmount = tradelines.filter(
    (row) => row && Object.prototype.hasOwnProperty.call(row, 'overdue_amount')
  );
  if (!withAmount.length) return null;
  return withAmount.reduce((sum, row) => sum + (Number(row.overdue_amount) || 0), 0);
}

async function getMaskedCrifSummary(userId, applicationId = null) {
  const t0 = Date.now();
  let row = null;
  if (applicationId) {
    row = await db.query(
      `SELECT ${CIBIL_SUMMARY_SELECT}
       FROM ${TABLES.CIBIL_REPORTS}
       WHERE user_id = ? AND loan_application_id = ? AND provider_result_code = 101
       ORDER BY id DESC LIMIT 1`,
      [userId, applicationId]
    );
  }
  if (!row && applicationId && (await isRepeatApplication(applicationId))) {
    // Reloan: show only this application's own pull (e.g. a fresh 102), never the earlier loan's report
    row = await db.query(
      `SELECT ${CIBIL_SUMMARY_SELECT}
       FROM ${TABLES.CIBIL_REPORTS}
       WHERE user_id = ? AND loan_application_id = ?
       ORDER BY id DESC LIMIT 1`,
      [userId, applicationId]
    );
    if (!row) return null;
  }
  if (!row) {
    row = await db
      .query(
        `SELECT ${CIBIL_SUMMARY_SELECT}, identity_variations_json
       FROM ${TABLES.CIBIL_REPORTS}
       WHERE user_id = ?
       ORDER BY id DESC LIMIT 1`,
        [userId]
      )
      .catch(() =>
        db.query(
          `SELECT ${CIBIL_SUMMARY_SELECT}
         FROM ${TABLES.CIBIL_REPORTS}
         WHERE user_id = ?
         ORDER BY id DESC LIMIT 1`,
          [userId]
        )
      );
    // User-wide fallback: only show when bureau PAN is known and matches applicant
    if (row) {
      if (!extractBureauPansFromRow(row).length) {
        const legacy = await loadLegacyIdentityVariationsFromRaw(row.id);
        if (legacy) {
          row = { ...row, identity_variations_json: JSON.stringify(legacy) };
        }
      }
      const applicantPan = await loadApplicantPan(userId);
      if (!rowMatchesApplicantPan(row, applicantPan, { requireKnown: true })) {
        console.warn(
          `[DigitapCRIF] getMaskedCrifSummary hiding report id=${row.id} — bureau PAN missing or mismatch vs applicant`
        );
        row = null;
      }
    }
  }
  const dbMs = Date.now() - t0;
  if (!row) return null;

  const parseT0 = Date.now();
  let tradelines = parseTradelinesJson(row.tradelines_json);
  if (!tradelines.length) {
    tradelines = await loadLegacyTradelinesFromRaw(row.id);
  }
  const requestSnapshot = await loadRequestSnapshot(row.id);
  const parseMs = Date.now() - parseT0;

  if (process.env.REQUEST_PHASE_TIMING === 'true' || process.env.NODE_ENV !== 'production') {
    console.info(
      `[DigitapCRIF] getMaskedCrifSummary user=${userId} app=${applicationId || 'n/a'} dbMs=${dbMs} parseMs=${parseMs} tradelines=${tradelines.length}`
    );
  }

  return {
    id: row.id,
    score: row.cibil_score,
    scoreDate: row.score_date,
    reportDate: row.report_date || row.created_at,
    fetchedAt: row.created_at,
    loanApplicationId: row.loan_application_id,
    alreadyFetched: Number(row.provider_result_code) === 101,
    provider: row.provider,
    resultCode: row.provider_result_code,
    verificationStatus: row.verification_status,
    isNewToCredit: Number(row.provider_result_code) === 102 || row.verification_status === 'no_record',
    summary: {
      totalAccounts: row.total_accounts,
      activeAccounts: row.active_accounts,
      closedAccounts: row.closed_accounts,
      overdueAccounts: row.overdue_accounts_count,
      inquiries6m: row.hard_inquiries_6months,
      inquiries12m: row.hard_inquiries_12months,
      daysPastDue: row.days_past_due,
      totalOverdueAmount: sumTradelineOverdue(tradelines) ?? row.total_overdue_amount,
    },
    tradelines,
    hasPdf: Boolean(row.pdf_storage_key),
    requestSnapshot,
  };
}

function normalizeInquiryRow(h) {
  if (!h || typeof h !== 'object') return null;
  return {
    lender_name: h['LENDER-NAME'] || h.lender_name || h.LENDER_NAME || null,
    lender_type: h['LENDER-TYPE'] || h.lender_type || null,
    inquiry_date: h['INQUIRY-DATE'] || h['INQUIRY-DT'] || h.inquiry_date || h.INQUIRY_DATE || h.date || null,
    ownership_type: h['OWNERSHIP-TYPE'] || h.ownership_type || null,
    purpose: h['CREDIT-INQ-PURPS-TYPE'] || h.PURPOSE || h.purpose || h.CREDIT_INQ_PURPS_TYPE || null,
    amount: h.AMOUNT || h.amount || null,
    loan_type: h['LOAN-TYPE'] || h.loan_type || null,
    remark: h.REMARK || h.remark || null,
  };
}

function normalizeEmploymentRow(row) {
  const detail = row?.['EMPLOYMENT-DETAIL'] || row?.EMPLOYMENT_DETAIL || row || {};
  return {
    occupation: detail.OCCUPATION || detail.occupation || null,
    account_type: detail['ACCT-TYPE'] || detail.ACCT_TYPE || detail.account_type || null,
    source: detail['SOURCE-INDICATOR'] || detail.SOURCE_INDICATOR || detail.source || null,
    first_reported: detail['FIRST-REPORTED-DT'] || detail.first_reported || null,
    last_reported: detail['LAST-REPORTED-DT'] || detail.last_reported || null,
  };
}

function extractScoreFactors(report) {
  const scoreArr = report?.SCORE || report?.scores;
  if (!Array.isArray(scoreArr) || !scoreArr.length) return [];
  const factors = scoreArr[0]?.FACTORS || scoreArr[0]?.factors || [];
  if (!Array.isArray(factors)) return [];
  return factors.map((f) => ({
    type: f.TYPE || f.type || null,
    description: f.DESC || f.desc || f.description || null,
  }));
}

function extractAccountsSummary(report) {
  const summary =
    report?.['ACCOUNTS-SUMMARY'] ||
    report?.ACCOUNTS_SUMMARY ||
    report?.account_summary ||
    null;
  if (!summary || typeof summary !== 'object') return null;
  const primary =
    summary['PRIMARY-ACCOUNTS-SUMMARY'] ||
    summary.PRIMARY_ACCOUNTS_SUMMARY ||
    summary.primary_accounts_summary ||
    {};
  const performAttrs = summary['PERFORM-ATTRIBUTES'] || summary.PERFORM_ATTRIBUTES || [];
  const additional = summary['ADDITIONAL-SUMMARY'] || summary.ADDITIONAL_SUMMARY || [];
  const perform = [];
  if (Array.isArray(performAttrs)) {
    for (const a of performAttrs) {
      perform.push({
        name: a['ATTR-NAME'] || a.ATTR_NAME || a.name || null,
        value: a['ATTR-VALUE'] ?? a.ATTR_VALUE ?? a.value ?? null,
      });
    }
  }
  const additionalList = [];
  if (Array.isArray(additional)) {
    for (const a of additional) {
      additionalList.push({
        name: a['ATTR-NAME'] || a.ATTR_NAME || a.name || null,
        value: a['ATTR-VALUE'] ?? a.ATTR_VALUE ?? a.value ?? null,
      });
    }
  }
  return {
    primary: {
      numberOfAccounts: primary['NUMBER-OF-ACCOUNTS'] ?? primary.NUMBER_OF_ACCOUNTS ?? null,
      activeAccounts: primary['ACTIVE-ACCOUNTS'] ?? primary.ACTIVE_ACCOUNTS ?? null,
      overdueAccounts: primary['OVERDUE-ACCOUNTS'] ?? primary.OVERDUE_ACCOUNTS ?? null,
      securedAccounts: primary['SECURED-ACCOUNTS'] ?? primary.SECURED_ACCOUNTS ?? null,
      unsecuredAccounts: primary['UNSECURED-ACCOUNTS'] ?? primary.UNSECURED_ACCOUNTS ?? null,
      totalCurrentBalance: primary['TOTAL-CURRENT-BALANCE'] ?? primary['CURRENT-BALANCE-UNSECURED'] ?? null,
      totalSanctionedAmt: primary['TOTAL-SANCTIONED-AMT'] ?? null,
      totalDisbursedAmt: primary['TOTAL-DISBURSED-AMT'] ?? null,
      totalAmtOverdue: primary['TOTAL-AMT-OVERDUE'] ?? null,
    },
    performAttributes: perform,
    additionalSummary: additionalList,
  };
}

function firstVariationValue(list) {
  if (!Array.isArray(list) || !list.length) return null;
  const v = list[0]?.value ?? list[0];
  return v != null && String(v).trim() ? String(v).trim() : null;
}

function allVariationValues(list) {
  if (!Array.isArray(list)) return [];
  return list
    .map((x) => (x?.value != null ? String(x.value).trim() : String(x || '').trim()))
    .filter(Boolean);
}

/**
 * Flatten REQUEST-DATA applicant + demog variations into a consumer info card payload.
 */
function extractConsumerInfo(raw, report, identityVariations) {
  const resultJson =
    raw?.result?.result_json ||
    raw?.result_json ||
    (raw?.parsed_data ? raw : null) ||
    {};
  const parsed = resultJson.parsed_data || resultJson.PARSED_DATA || {};
  const b2c = parsed['B2C-REPORT'] || parsed.B2C_REPORT || report?._b2c || {};
  const applicant =
    b2c?.['REQUEST-DATA']?.['APPLICANT-SEGMENT'] ||
    b2c?.REQUEST_DATA?.APPLICANT_SEGMENT ||
    {};

  const first = applicant['FIRST-NAME'] || applicant.FIRST_NAME || '';
  const middle = applicant['MIDDLE-NAME'] || applicant.MIDDLE_NAME || '';
  const last = applicant['LAST-NAME'] || applicant.LAST_NAME || '';
  const nameFromRequest = [first, middle, last].filter(Boolean).join(' ').trim() || null;

  const ids = Array.isArray(applicant.IDS) ? applicant.IDS : [];
  const panFromIds = ids.find((i) => String(i.TYPE || i.type || '').toUpperCase() === 'ID07');
  const voterFromIds = ids.find((i) =>
    ['ID03', 'VOTER', 'VOTERID'].includes(String(i.TYPE || i.type || '').toUpperCase())
  );

  const phonesReq = Array.isArray(applicant.PHONES)
    ? applicant.PHONES.map((p) => p.VALUE || p.value).filter(Boolean)
    : [];
  const emailsReq = Array.isArray(applicant.EMAILS)
    ? applicant.EMAILS.map((e) => e.EMAIL || e.email || e.VALUE).filter(Boolean)
    : [];
  const addressesReq = Array.isArray(applicant.ADDRESSES)
    ? applicant.ADDRESSES.map((a) =>
        [a.ADDRESSTEXT || a.address_text, a.CITY, a.STATE, a.PIN || a.PINCODE]
          .filter(Boolean)
          .join(', ')
      ).filter(Boolean)
    : [];

  const iv = identityVariations || {};
  const dobObj = applicant.DOB || {};
  const dob =
    dobObj['DOB-DT'] ||
    dobObj.DOB_DT ||
    firstVariationValue(iv.dobs) ||
    null;

  return {
    name: nameFromRequest || firstVariationValue(iv.names) || null,
    pan: (panFromIds?.VALUE || panFromIds?.value || firstVariationValue(iv.pans) || null)?.toString().toUpperCase() || null,
    dob,
    gender: applicant.GENDER || applicant.gender || null,
    phones: [...new Set([...phonesReq, ...allVariationValues(iv.phones)])],
    emails: [...new Set([...emailsReq, ...allVariationValues(iv.emails)])],
    voterId: voterFromIds?.VALUE || voterFromIds?.value || firstVariationValue(iv.voterIds) || null,
    passport: null,
    ckyc: null,
    address: addressesReq[0] || firstVariationValue(iv.addresses) || null,
    addresses: [...new Set([...addressesReq, ...allVariationValues(iv.addresses)])],
  };
}

/**
 * Slim identity/demog variations for Fraud tab — never selects raw_report_json on the hot path.
 * One-time backfill from raw for older rows missing identity_variations_json.
 */
async function getCrifIdentityVariations(userId, applicationId = null) {
  const selectCols = `id, loan_application_id, identity_variations_json`;
  let row = null;
  if (applicationId) {
    row = await db
      .query(
        `SELECT ${selectCols}
         FROM ${TABLES.CIBIL_REPORTS}
         WHERE user_id = ? AND loan_application_id = ? AND provider_result_code = 101
         ORDER BY id DESC LIMIT 1`,
        [userId, applicationId]
      )
      .catch(async (err) => {
        // Column missing before migration 183 — fall back without it
        if (String(err.message || '').includes('identity_variations_json')) {
          return db.query(
            `SELECT id, loan_application_id
             FROM ${TABLES.CIBIL_REPORTS}
             WHERE user_id = ? AND loan_application_id = ? AND provider_result_code = 101
             ORDER BY id DESC LIMIT 1`,
            [userId, applicationId]
          );
        }
        throw err;
      });
  }
  if (!row && applicationId && (await isRepeatApplication(applicationId))) {
    row = await db
      .query(
        `SELECT ${selectCols}
         FROM ${TABLES.CIBIL_REPORTS}
         WHERE user_id = ? AND loan_application_id = ?
         ORDER BY id DESC LIMIT 1`,
        [userId, applicationId]
      )
      .catch(() => null);
    if (!row) return null;
  }
  if (!row) {
    row = await db
      .query(
        `SELECT ${selectCols}
         FROM ${TABLES.CIBIL_REPORTS}
         WHERE user_id = ?
         ORDER BY id DESC LIMIT 1`,
        [userId]
      )
      .catch(async (err) => {
        if (String(err.message || '').includes('identity_variations_json')) {
          return db.query(
            `SELECT id, loan_application_id
             FROM ${TABLES.CIBIL_REPORTS}
             WHERE user_id = ?
             ORDER BY id DESC LIMIT 1`,
            [userId]
          );
        }
        throw err;
      });
    if (row) {
      // Prefer variations column; if empty, backfill from raw before PAN check
      if (!extractBureauPansFromRow(row).length) {
        const legacy = await loadLegacyIdentityVariationsFromRaw(row.id);
        if (legacy) {
          row = { ...row, identity_variations_json: JSON.stringify(legacy) };
        }
      }
      const applicantPan = await loadApplicantPan(userId);
      if (!rowMatchesApplicantPan(row, applicantPan, { requireKnown: true })) {
        console.warn(
          `[DigitapCRIF] getCrifIdentityVariations hiding report id=${row.id} — bureau PAN missing or mismatch vs applicant`
        );
        row = null;
      }
    }
  }
  if (!row) return null;

  let identity_variations = parseIdentityVariationsJson(row.identity_variations_json);
  if (!identity_variations) {
    identity_variations = await loadLegacyIdentityVariationsFromRaw(row.id);
    if (identity_variations) {
      await db
        .update(
          TABLES.CIBIL_REPORTS,
          { identity_variations_json: JSON.stringify(identity_variations) },
          'id = ?',
          [row.id]
        )
        .catch(() => {});
    }
  }

  return {
    id: row.id,
    loanApplicationId: row.loan_application_id,
    identity_variations,
  };
}

/**
 * Full CRIF detail for admin CIBIL tab — re-parses raw_report_json (not slim tradelines).
 */
async function getFullCrifDetail(userId, applicationId = null) {
  const detailSelect = `id, user_id, loan_application_id, cibil_score, score_date, total_accounts,
              active_accounts, closed_accounts, overdue_accounts_count, hard_inquiries_6months,
              hard_inquiries_12months, days_past_due, total_overdue_amount, provider,
              provider_result_code, report_date, created_at, pdf_storage_key, verification_status,
              raw_report_json, identity_variations_json`;
  let row = null;
  if (applicationId) {
    row = await db
      .query(
        `SELECT ${detailSelect}
       FROM ${TABLES.CIBIL_REPORTS}
       WHERE user_id = ? AND loan_application_id = ? AND provider_result_code = 101
       ORDER BY id DESC LIMIT 1`,
        [userId, applicationId]
      )
      .catch(async (err) => {
        // identity_variations_json may be missing before migration 183
        if (String(err.message || '').includes('identity_variations_json')) {
          return db.query(
            `SELECT id, user_id, loan_application_id, cibil_score, score_date, total_accounts,
                    active_accounts, closed_accounts, overdue_accounts_count, hard_inquiries_6months,
                    hard_inquiries_12months, days_past_due, total_overdue_amount, provider,
                    provider_result_code, report_date, created_at, pdf_storage_key, verification_status,
                    raw_report_json
             FROM ${TABLES.CIBIL_REPORTS}
             WHERE user_id = ? AND loan_application_id = ? AND provider_result_code = 101
             ORDER BY id DESC LIMIT 1`,
            [userId, applicationId]
          );
        }
        throw err;
      });
  }
  if (!row && applicationId && (await isRepeatApplication(applicationId))) {
    // Reloan: never fall back to an earlier loan's report
    row = await db
      .query(
        `SELECT ${detailSelect}
       FROM ${TABLES.CIBIL_REPORTS}
       WHERE user_id = ? AND loan_application_id = ?
       ORDER BY id DESC LIMIT 1`,
        [userId, applicationId]
      )
      .catch(async (err) => {
        if (String(err.message || '').includes('identity_variations_json')) {
          return db.query(
            `SELECT id, user_id, loan_application_id, cibil_score, score_date, total_accounts,
                    active_accounts, closed_accounts, overdue_accounts_count, hard_inquiries_6months,
                    hard_inquiries_12months, days_past_due, total_overdue_amount, provider,
                    provider_result_code, report_date, created_at, pdf_storage_key, verification_status,
                    raw_report_json
             FROM ${TABLES.CIBIL_REPORTS}
             WHERE user_id = ? AND loan_application_id = ?
             ORDER BY id DESC LIMIT 1`,
            [userId, applicationId]
          );
        }
        throw err;
      });
    if (!row) return null;
  }
  if (!row) {
    row = await db
      .query(
        `SELECT ${detailSelect}
       FROM ${TABLES.CIBIL_REPORTS}
       WHERE user_id = ?
       ORDER BY id DESC LIMIT 1`,
        [userId]
      )
      .catch(async (err) => {
        if (String(err.message || '').includes('identity_variations_json')) {
          return db.query(
            `SELECT id, user_id, loan_application_id, cibil_score, score_date, total_accounts,
                    active_accounts, closed_accounts, overdue_accounts_count, hard_inquiries_6months,
                    hard_inquiries_12months, days_past_due, total_overdue_amount, provider,
                    provider_result_code, report_date, created_at, pdf_storage_key, verification_status,
                    raw_report_json
             FROM ${TABLES.CIBIL_REPORTS}
             WHERE user_id = ?
             ORDER BY id DESC LIMIT 1`,
            [userId]
          );
        }
        throw err;
      });
    if (row) {
      const applicantPan = await loadApplicantPan(userId);
      if (!rowMatchesApplicantPan(row, applicantPan, { requireKnown: true })) {
        console.warn(
          `[DigitapCRIF] getFullCrifDetail hiding report id=${row.id} — bureau PAN missing or mismatch vs applicant`
        );
        row = null;
      }
    }
  }
  if (!row) return null;

  let raw = null;
  if (row.raw_report_json) {
    try {
      raw =
        typeof row.raw_report_json === 'string'
          ? JSON.parse(row.raw_report_json)
          : row.raw_report_json;
    } catch {
      raw = { _parse_error: true, preview: String(row.raw_report_json).slice(0, 200) };
    }
  }

  let mappedBundle = null;
  try {
    mappedBundle = mapDigitapCrifResponse(raw && !raw._parse_error ? raw : {});
  } catch (err) {
    console.warn('[DigitapCRIF] getFullCrifDetail map failed:', err.message);
  }

  const mapped = mappedBundle?.mapped || {};
  const report = mappedBundle?.creditReport || {};
  const tradelines = Array.isArray(mappedBundle?.tradelines) ? mappedBundle.tradelines : [];
  const directCrif = String(row.provider || '').toLowerCase() === 'crif_credgenx';

  const inquiriesRaw = Array.isArray(mapped.inquiry_history) ? mapped.inquiry_history : [];
  const inquiry_history = inquiriesRaw.map(normalizeInquiryRow).filter(Boolean);

  const employmentRaw = Array.isArray(mapped.employment_details)
    ? mapped.employment_details
    : Array.isArray(report['EMPLOYMENT-DETAILS'])
      ? report['EMPLOYMENT-DETAILS']
      : [];
  const employment_details = employmentRaw.map(normalizeEmploymentRow);

  const alerts = Array.isArray(report.ALERTS)
    ? report.ALERTS
    : Array.isArray(report.alerts)
      ? report.alerts
      : [];

  const identity_variations = mapped.identity_variations || null;
  const consumer = extractConsumerInfo(
    raw && !raw._parse_error ? raw : null,
    report,
    identity_variations
  );

  return {
    id: row.id,
    score: row.cibil_score ?? mapped.cibil_score,
    scoreDate: row.score_date || mapped.score_date,
    reportDate: row.report_date || row.created_at,
    fetchedAt: row.created_at,
    loanApplicationId: row.loan_application_id,
    alreadyFetched: Number(row.provider_result_code) === 101,
    provider: row.provider || mapped.provider,
    resultCode: row.provider_result_code ?? mapped.provider_result_code,
    verificationStatus: row.verification_status || mapped.verification_status,
    isNewToCredit:
      Number(row.provider_result_code ?? mapped.provider_result_code) === 102 ||
      (row.verification_status || mapped.verification_status) === 'no_record',
    summary: {
      totalAccounts: directCrif ? (mapped.total_accounts ?? row.total_accounts) : (row.total_accounts ?? mapped.total_accounts),
      activeAccounts: directCrif ? (mapped.active_accounts ?? row.active_accounts) : (row.active_accounts ?? mapped.active_accounts),
      closedAccounts: directCrif ? (mapped.closed_accounts ?? row.closed_accounts) : (row.closed_accounts ?? mapped.closed_accounts),
      overdueAccounts: directCrif ? (mapped.overdue_accounts_count ?? row.overdue_accounts_count) : (row.overdue_accounts_count ?? mapped.overdue_accounts_count),
      inquiries6m: directCrif ? (mapped.hard_inquiries_6months ?? row.hard_inquiries_6months) : (row.hard_inquiries_6months ?? mapped.hard_inquiries_6months),
      inquiries12m: directCrif ? (mapped.hard_inquiries_12months ?? row.hard_inquiries_12months) : (row.hard_inquiries_12months ?? mapped.hard_inquiries_12months),
      daysPastDue: directCrif ? (mapped.days_past_due ?? row.days_past_due) : (row.days_past_due ?? mapped.days_past_due),
      totalOverdueAmount:
        (directCrif ? (mapped.total_overdue_amount ?? row.total_overdue_amount) : sumTradelineOverdue(tradelines) ?? row.total_overdue_amount ?? mapped.total_overdue_amount),
    },
    consumer,
    tradelines,
    inquiry_history,
    identity_variations,
    employment_details,
    score_factors: extractScoreFactors(report),
    score_trends: mapped.score_trends || null,
    accounts_summary: extractAccountsSummary(report),
    alerts,
    hasPdf: Boolean(row.pdf_storage_key),
    requestSnapshot: await loadRequestSnapshot(row.id),
    raw: raw && !raw._parse_error ? raw : null,
  };
}

async function getCrifPdfSignedUrl(reportId, { userId, expiresInSeconds = 300 } = {}) {
  const row = await db.query(
    `SELECT id, user_id, pdf_storage_key FROM ${TABLES.CIBIL_REPORTS} WHERE id = ? LIMIT 1`,
    [reportId]
  );
  if (!row?.pdf_storage_key) {
    throw Object.assign(new Error('CRIF PDF not available'), { code: 'CRIF_PDF_MISSING' });
  }
  if (userId && Number(row.user_id) !== Number(userId)) {
    throw Object.assign(new Error('CRIF PDF access denied'), { code: 'CRIF_PDF_FORBIDDEN' });
  }
  const url = s3Service.getSignedDownloadUrl(row.pdf_storage_key, expiresInSeconds);
  return { url, expiresInSeconds, reportId: row.id };
}

module.exports = {
  fetchCreditReport,
  findFreshReport,
  findReportForApplication,
  findReusableReport,
  loadApplicantBundle,
  validateApplicant,
  buildDigitapCrifBody,
  formatDigitapStateForApi,
  formatDigitapCityForApi,
  sanitizeDigitapAddress,
  formatDigitapDobForApi,
  formatDigitapGenderForApi,
  persistMappedReport,
  getMaskedCrifSummary,
  getCrifIdentityVariations,
  getFullCrifDetail,
  getCrifPdfSignedUrl,
  slimIdentityVariationsForStorage,
  downloadAndStorePdf,
  extractBureauPansFromMapped,
  extractBureauPansFromRow,
  rowMatchesApplicantPan,
  normalizePan,
  isBureauPanMismatch,
  reportPanCompatible,
  PROVIDER,
};
