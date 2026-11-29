/**
 * Reloan carry-forward: a returning customer's new lead receives copies of the previous
 * lead's UAN fetch, references (with their verification + call audio) and documents.
 * Copies record their source row; original rows are never modified.
 */
const db = require('../../../../config/database');
const TABLES = require('../../../../config/tables');
const { STEP_STATUS, RELOAN_CARRY_FORWARD_MAX_AGE_DAYS } = require('../../../../config/constants');
const { normalizeIndianMobile } = require('../../../../utils/common/helpers');
const eventService = require('../../../../services/audit/eventService');

const UAN_TABLE = 'tbl_uan_verifications';

// Statuses after which a lead's data is frozen (signed, disbursed or finished)
const LOCKED_STATUSES = new Set([
  'esign_completed', 'mandate_pending', 'payment_pending', 'disbursed',
  'closed', 'defaulted', 'settled', 'rejected', 'cancelled', 'offer_rejected',
]);

const MAX_SALARY_SLIPS = 3;

function maxAgeCutoff() {
  return new Date(Date.now() - RELOAN_CARRY_FORWARD_MAX_AGE_DAYS * 24 * 60 * 60 * 1000);
}

function isFresh(value) {
  if (!value) return false;
  const d = new Date(value);
  return !Number.isNaN(d.getTime()) && d >= maxAgeCutoff();
}

function updateStep(userId, stepName, applicationId) {
  const { updateApplicationStep } = require('./loanService');
  return updateApplicationStep(userId, stepName, STEP_STATUS.COMPLETED, applicationId);
}

function recordCarryForward(userId, applicationId, payload) {
  return eventService.recordEvent({
    eventType: 'RELOAN_CARRY_FORWARD',
    targetTable: TABLES.LOAN_APPLICATIONS,
    targetId: applicationId,
    userId,
    payload,
  });
}

/** mysql2 returns JSON columns as objects; bind params must be scalars. */
function toInsertable(row) {
  const out = {};
  for (const [key, value] of Object.entries(row)) {
    if (value === undefined) out[key] = null;
    else if (value !== null && typeof value === 'object' && !(value instanceof Date) && !Buffer.isBuffer(value)) {
      out[key] = JSON.stringify(value);
    } else out[key] = value;
  }
  return out;
}

/** Row copy for insert: drops identity/timestamps that must be regenerated, keeps created_at. */
function buildCopy(row, applicationId, now) {
  const copy = toInsertable(row);
  delete copy.id;
  delete copy.updated_at;
  copy.loan_application_id = applicationId;
  copy.source_application_id = row.loan_application_id || null;
  copy.source_document_id = row.id;
  copy.carried_forward_at = now;
  return copy;
}

async function loadTargetApplication(applicationId) {
  const app = await db.select(TABLES.LOAN_APPLICATIONS, 'id, user_id, application_status', 'id = ?', [applicationId]);
  if (!app) return null;
  if (LOCKED_STATUSES.has(String(app.application_status || '').toLowerCase())) return null;
  return app;
}

// ==========================================
// UAN
// ==========================================

async function carryForwardUan(userId, applicationId) {
  const existing = await db.select(UAN_TABLE, 'id', 'application_id = ?', [applicationId]);
  if (existing) return null;

  const source = await db.select(
    UAN_TABLE,
    '*',
    `user_id = ? AND status = 'success' AND (application_id IS NULL OR application_id != ?)
     AND created_at >= ? ORDER BY created_at DESC, id DESC LIMIT 1`,
    [userId, applicationId, maxAgeCutoff()]
  );
  if (!source) return null;

  const copy = toInsertable(source);
  delete copy.id;
  delete copy.updated_at;
  copy.application_id = applicationId;
  copy.unique_request_id = `CF_${source.id}_${applicationId}`;
  copy.source_application_id = source.application_id || null;
  copy.carried_forward_at = new Date();

  const result = await db.insert(UAN_TABLE, copy);

  if (source.uan) {
    await db.update(TABLES.LOAN_APPLICATIONS, { uan: source.uan }, 'id = ?', [applicationId]).catch((err) => {
      console.warn(`[ReloanCarryForward] Could not set uan on application ${applicationId}:`, err.message);
    });
  }

  await recordCarryForward(userId, applicationId, {
    kind: 'uan',
    source_application_id: source.application_id || null,
    source_id: source.id,
    new_id: result.insertId,
  });
  return result.insertId;
}

// ==========================================
// References
// ==========================================

/**
 * Prefer a prior call that actually has audio so auto-verified refs play on the new lead.
 */
async function resolveBestRecordedCallId(source) {
  if (!source) return null;
  const linkedId = Number(source.verification_call_id);
  if (Number.isFinite(linkedId) && linkedId > 0) {
    const linked = await db.select(
      TABLES.CALL_LOGS,
      'id, recording_key, recording_url',
      'id = ?',
      [linkedId]
    ).catch(() => null);
    if (linked && (linked.recording_key || linked.recording_url)) return linked.id;
  }

  if (source.id) {
    const byRef = await db.query(
      `SELECT id FROM ${TABLES.CALL_LOGS}
       WHERE reference_id = ?
         AND (
           (recording_key IS NOT NULL AND TRIM(recording_key) != '')
           OR (recording_url IS NOT NULL AND TRIM(recording_url) != '')
         )
       ORDER BY id DESC
       LIMIT 1`,
      [source.id]
    ).catch(() => null);
    if (byRef?.id) return byRef.id;
  }

  const mobile = normalizeIndianMobile(source.reference_mobile);
  if (source.user_id && mobile) {
    const rows = await db.queryAll(
      `SELECT cl.id, rd.reference_mobile
       FROM ${TABLES.CALL_LOGS} cl
       INNER JOIN ${TABLES.REFERENCE_DETAILS} rd ON rd.id = cl.reference_id
       WHERE rd.user_id = ?
         AND (
           (cl.recording_key IS NOT NULL AND TRIM(cl.recording_key) != '')
           OR (cl.recording_url IS NOT NULL AND TRIM(cl.recording_url) != '')
         )
       ORDER BY cl.id DESC
       LIMIT 100`,
      [source.user_id]
    ).catch(() => []);
    const match = (rows || []).find((row) => normalizeIndianMobile(row.reference_mobile) === mobile);
    if (match?.id) return match.id;
  }

  return Number.isFinite(linkedId) && linkedId > 0 ? linkedId : null;
}

async function verificationFieldsFrom(source) {
  const recordedCallId = await resolveBestRecordedCallId(source);
  return {
    verification_status: 'verified',
    verified_at: source.verified_at,
    verified_by: source.verified_by || null,
    verification_call_id: recordedCallId || source.verification_call_id || null,
    auto_verified: 1,
    verification_source_application_id:
      source.verification_source_application_id || source.loan_application_id || null,
  };
}

function isReusableVerification(ref) {
  return String(ref?.verification_status || '').toLowerCase() === 'verified' && isFresh(ref.verified_at);
}

async function loadPreviousReferences(userId, applicationId) {
  return db.selectAll(
    TABLES.REFERENCE_DETAILS,
    '*',
    'user_id = ? AND (loan_application_id IS NULL OR loan_application_id != ?)',
    [userId, applicationId],
    'ORDER BY created_at DESC, id DESC'
  );
}

/** Customer-level reference status, computed from this lead's references only. */
async function recomputeCustomerReferenceStatus(userId, applicationId) {
  let refs = applicationId
    ? await db.selectAll(TABLES.REFERENCE_DETAILS, 'id, verification_status', 'loan_application_id = ?', [applicationId])
    : [];
  if (!refs || refs.length === 0) {
    refs = await db.selectAll(
      TABLES.REFERENCE_DETAILS,
      'id, verification_status',
      'user_id = ? AND loan_application_id IS NULL',
      [userId]
    );
  }
  const list = refs || [];
  const verifiedCount = list.filter((r) => r.verification_status === 'verified').length;
  const required = Math.min(2, list.length || 1);
  let status = 'pending';
  if (verifiedCount >= required && list.length > 0) status = 'verified';
  else if (list.some((r) => r.verification_status === 'failed') && verifiedCount === 0) status = 'failed';

  await db.update(TABLES.USERS, { reference_verification_status: status }, 'id = ?', [userId]);
  return status;
}

async function completeReferenceStepIfVerified(userId, applicationId) {
  const verifiedCount = await db.count(
    TABLES.REFERENCE_DETAILS,
    "loan_application_id = ? AND verification_status = 'verified'",
    [applicationId]
  );
  if (verifiedCount >= 2) {
    await updateStep(userId, 'reference', applicationId);
  }
}

async function carryForwardReferences(userId, applicationId) {
  const currentCount = await db.count(TABLES.REFERENCE_DETAILS, 'loan_application_id = ?', [applicationId]);
  if (currentCount > 0) {
    const verified = await autoVerifyMatchingReferences(userId, applicationId);
    if (verified > 0) {
      await completeReferenceStepIfVerified(userId, applicationId);
      await recomputeCustomerReferenceStatus(userId, applicationId);
    }
    return { copied: 0, verified };
  }

  const previous = await loadPreviousReferences(userId, applicationId);
  const seenMobiles = new Set();
  const sources = [];
  for (const ref of previous || []) {
    const mobile = normalizeIndianMobile(ref.reference_mobile);
    if (!mobile || seenMobiles.has(mobile)) continue;
    seenMobiles.add(mobile);
    sources.push(ref);
    if (sources.length >= 2) break;
  }
  if (sources.length === 0) return { copied: 0, verified: 0 };

  let verified = 0;
  for (const source of sources) {
    const row = {
      user_id: userId,
      loan_application_id: applicationId,
      reference_type: source.reference_type,
      reference_name: source.reference_name,
      reference_mobile: source.reference_mobile,
      reference_email: source.reference_email || null,
      relationship: source.relationship,
      verification_status: 'pending',
      source_reference_id: source.id,
    };
    if (isReusableVerification(source)) {
      Object.assign(row, await verificationFieldsFrom(source));
      verified += 1;
    }
    const result = await db.insert(TABLES.REFERENCE_DETAILS, row);
    await recordCarryForward(userId, applicationId, {
      kind: 'reference',
      source_application_id: source.loan_application_id || null,
      source_id: source.id,
      new_id: result.insertId,
      auto_verified: row.auto_verified === 1,
    });
  }

  await completeReferenceStepIfVerified(userId, applicationId);
  await recomputeCustomerReferenceStatus(userId, applicationId);
  return { copied: sources.length, verified };
}

/** Pending references on this lead whose mobile was verified on another lead recently become verified. */
async function autoVerifyMatchingReferences(userId, applicationId) {
  if (!userId || !applicationId) return 0;
  const pending = await db.selectAll(
    TABLES.REFERENCE_DETAILS,
    'id, reference_mobile, source_reference_id',
    "loan_application_id = ? AND (verification_status IS NULL OR verification_status = 'pending')",
    [applicationId]
  );
  if (!pending?.length) return 0;

  const previous = await loadPreviousReferences(userId, applicationId);
  const verifiedByMobile = new Map();
  for (const ref of previous || []) {
    if (!isReusableVerification(ref)) continue;
    const mobile = normalizeIndianMobile(ref.reference_mobile);
    const current = verifiedByMobile.get(mobile);
    if (!current || new Date(ref.verified_at) > new Date(current.verified_at)) {
      verifiedByMobile.set(mobile, ref);
    }
  }
  if (verifiedByMobile.size === 0) return 0;

  let count = 0;
  for (const ref of pending) {
    const source = verifiedByMobile.get(normalizeIndianMobile(ref.reference_mobile));
    if (!source) continue;
    await db.update(
      TABLES.REFERENCE_DETAILS,
      {
        ...(await verificationFieldsFrom(source)),
        source_reference_id: ref.source_reference_id || source.id,
      },
      'id = ?',
      [ref.id]
    );
    await recordCarryForward(userId, applicationId, {
      kind: 'reference_verification',
      source_application_id: source.loan_application_id || null,
      source_id: source.id,
      reference_id: ref.id,
    });
    count += 1;
  }
  return count;
}

// ==========================================
// Documents
// ==========================================

async function insertCopies(userId, applicationId, table, kind, rows) {
  const now = new Date();
  const ids = [];
  for (const row of rows) {
    const result = await db.insert(table, buildCopy(row, applicationId, now));
    ids.push(result.insertId);
    await recordCarryForward(userId, applicationId, {
      kind,
      source_application_id: row.loan_application_id || null,
      source_id: row.id,
      new_id: result.insertId,
    });
  }
  return ids.length;
}

function previousRowsWhere(extra = '') {
  return `user_id = ? AND (loan_application_id IS NULL OR loan_application_id != ?)${extra ? ` AND ${extra}` : ''}`;
}

function presentHasDocType(presentTypes, type) {
  if (presentTypes.has(type)) return true;
  if ((type === 'aadhaar_front' || type === 'aadhaar_back') && presentTypes.has('aadhaar_card')) return true;
  if (type === 'pan_front' && presentTypes.has('pan_card')) return true;
  return false;
}

/**
 * Copy missing residence/identity proofs onto this lead (including Aadhaar/PAN).
 * Always fills gaps by type — not blocked by other document kinds already carried.
 * Legacy `aadhaar_card` becomes both front and back when those slots are empty.
 */
async function carryForwardResidenceProofs(userId, applicationId) {
  const [current, previous] = await Promise.all([
    db.selectAll(TABLES.RESIDENCE_PROOFS, 'document_type', 'loan_application_id = ?', [applicationId]),
    db.selectAll(
      TABLES.RESIDENCE_PROOFS,
      '*',
      previousRowsWhere("(verification_status IS NULL OR verification_status != 'rejected')"),
      [userId, applicationId],
      'ORDER BY created_at DESC, id DESC'
    ),
  ]);
  const presentTypes = new Set((current || []).map((r) => String(r.document_type || '').toLowerCase()));
  const latestByType = new Map();

  const take = (type, row) => {
    if (!type || !row?.document_url) return;
    if (presentHasDocType(presentTypes, type) || latestByType.has(type)) return;
    latestByType.set(type, row.document_type === type ? row : { ...row, document_type: type });
  };

  for (const row of previous || []) {
    if (!row.document_url) continue;
    const type = String(row.document_type || '').toLowerCase();
    if (type === 'aadhaar_card') {
      take('aadhaar_front', row);
      take('aadhaar_back', row);
      continue;
    }
    if (type === 'pan_card') {
      take('pan_front', row);
      continue;
    }
    take(type, row);
  }
  return insertCopies(userId, applicationId, TABLES.RESIDENCE_PROOFS, 'residence_proof', [...latestByType.values()]);
}

async function carryForwardOtherDocuments(userId, applicationId) {
  const [current, previous] = await Promise.all([
    db.selectAll(TABLES.APPLICATION_OTHER_DOCUMENTS, 'document_label', 'loan_application_id = ?', [applicationId]),
    db.selectAll(
      TABLES.APPLICATION_OTHER_DOCUMENTS,
      '*',
      'user_id = ? AND loan_application_id != ?',
      [userId, applicationId],
      'ORDER BY created_at DESC, id DESC'
    ),
  ]);
  const presentLabels = new Set((current || []).map((r) => String(r.document_label || '').toLowerCase()));
  const latestByLabel = new Map();
  for (const row of previous || []) {
    const label = String(row.document_label || '').toLowerCase();
    if (!row.document_url || presentLabels.has(label) || latestByLabel.has(label)) continue;
    latestByLabel.set(label, row);
  }
  return insertCopies(userId, applicationId, TABLES.APPLICATION_OTHER_DOCUMENTS, 'other_document', [...latestByLabel.values()]);
}

async function carryForwardBankStatements(userId, applicationId) {
  const currentCount = await db.count(TABLES.BANK_STATEMENTS, 'loan_application_id = ?', [applicationId]);
  if (currentCount > 0) return 0;
  const latest = await db.select(
    TABLES.BANK_STATEMENTS,
    '*',
    `${previousRowsWhere("statement_url IS NOT NULL AND statement_url != '' AND created_at >= ?")}
     ORDER BY created_at DESC, id DESC LIMIT 1`,
    [userId, applicationId, maxAgeCutoff()]
  );
  if (!latest) return 0;
  return insertCopies(userId, applicationId, TABLES.BANK_STATEMENTS, 'bank_statement', [latest]);
}

async function carryForwardSalarySlips(userId, applicationId) {
  const currentCount = await db.count(TABLES.SALARY_SLIPS, 'loan_application_id = ?', [applicationId]);
  if (currentCount > 0) return 0;
  const previous = await db.selectAll(
    TABLES.SALARY_SLIPS,
    '*',
    previousRowsWhere("(verification_status IS NULL OR verification_status != 'rejected') AND created_at >= ?"),
    [userId, applicationId, maxAgeCutoff()],
    'ORDER BY created_at DESC, id DESC'
  );
  const latestByMonth = new Map();
  for (const row of previous || []) {
    const tag = String(row.month_tag || `slip_${row.id}`);
    if (!row.file_url || latestByMonth.has(tag)) continue;
    latestByMonth.set(tag, row);
    if (latestByMonth.size >= MAX_SALARY_SLIPS) break;
  }
  return insertCopies(userId, applicationId, TABLES.SALARY_SLIPS, 'salary_slip', [...latestByMonth.values()]);
}

/** One-shot kinds: once carried, do not re-add if the customer removed them. Residence/identity always gap-fills. */
async function hasCarriedDocumentKind(applicationId, kind) {
  const row = await db.query(
    `SELECT id FROM tbl_event_stream
     WHERE event_type = 'RELOAN_CARRY_FORWARD' AND target_table = ? AND target_id = ?
       AND JSON_UNQUOTE(JSON_EXTRACT(payload, '$.kind')) = ?
     LIMIT 1`,
    [TABLES.LOAN_APPLICATIONS, applicationId, kind]
  ).catch(() => null);
  return Boolean(row);
}

async function carryForwardDocuments(userId, applicationId, options = {}) {
  // Identity/residence gaps are always filled (even after a prior bank/salary carry).
  const residenceProofs = await carryForwardResidenceProofs(userId, applicationId);

  const otherDocuments = (await hasCarriedDocumentKind(applicationId, 'other_document'))
    ? 0
    : await carryForwardOtherDocuments(userId, applicationId);
  const bankStatements = options.skipBankStatement || (await hasCarriedDocumentKind(applicationId, 'bank_statement'))
    ? 0
    : await carryForwardBankStatements(userId, applicationId);
  const salarySlips = (await hasCarriedDocumentKind(applicationId, 'salary_slip'))
    ? 0
    : await carryForwardSalarySlips(userId, applicationId);

  if (bankStatements > 0) {
    await updateStep(userId, 'bank_statement', applicationId);
  }
  return { residenceProofs, otherDocuments, bankStatements, salarySlips };
}

// ==========================================
// eNACH Mandate Carry-Forward (Reloan)
// ==========================================

async function carryForwardMandate(userId, applicationId) {
  const existing = await db.select(
    TABLES.MANDATE_REGISTRATIONS,
    'id',
    'loan_application_id = ? AND status = ?',
    [applicationId, 'registered']
  );
  if (existing) return null;

  const mandateService = require('../../../kyc/services/mandateService');
  // F6: findReusableMandate already requires current bank fingerprint match
  const reusable = await mandateService.findReusableMandate(userId, applicationId);
  if (!reusable) return null;

  // Reuse only when prior NPCI ceiling covers this loan's 3× EMI; else force fresh eNACH
  const { resolveMandateMaxAmount } = require('../../../../utils/mandate/mandateAmount');
  const application = await db.select(TABLES.LOAN_APPLICATIONS, '*', 'id = ?', [applicationId]);
  const firstRepayment = await db.select(
    TABLES.REPAYMENTS,
    'id, amount',
    'loan_application_id = ? ORDER BY due_date ASC, id ASC LIMIT 1',
    [applicationId]
  );
  const computedMax = resolveMandateMaxAmount(application || {}, firstRepayment);
  const priorMax = parseFloat(reusable.mandate_amount);
  if (Number.isFinite(priorMax) && priorMax > 0 && priorMax < computedMax) {
    console.warn(
      `[ReloanCarryForward] Mandate carry skipped for app ${applicationId}: prior ceiling ₹${Math.ceil(priorMax)} < required ₹${computedMax}`
    );
    return null;
  }

  const now = new Date();
  const mandateAmount = Number.isFinite(priorMax) && priorMax > 0
    ? Math.max(1, Math.ceil(priorMax))
    : computedMax;
  const copy = {
    loan_application_id: applicationId,
    user_id: userId,
    mandate_request_id: reusable.mandate_request_id || `RELOAN_${applicationId}_${Date.now()}`.slice(0, 40),
    nach_txn_id: reusable.nach_txn_id || `RELOAN_${applicationId}`,
    provider: reusable.provider || 'easebuzz',
    mandate_type: reusable.mandate_type || 'nach',
    auth_mode: reusable.auth_mode || 'hosted',
    mandate_amount: mandateAmount,
    status: 'registered',
    umrn: reusable.umrn || null,
    frequency: reusable.frequency || 'AS_AND_WHEN_PRESENTED',
    customer_authentication_id: reusable.customer_authentication_id || null,
    access_key: reusable.access_key || null,
    easebuzz_mandate_id: reusable.easebuzz_mandate_id || null,
    bank_account_fingerprint: reusable.bank_account_fingerprint || null,
    is_manual_verified: 1,
    provider_response: JSON.stringify({
      reused_from_application_id: reusable.loan_application_id,
      reused_mandate_id: reusable.id,
      umrn: reusable.umrn,
      bank_account_fingerprint: reusable.bank_account_fingerprint || null,
      reloan: true,
      carried_forward_at: now,
      prior_mandate_amount: Number.isFinite(priorMax) ? priorMax : null,
      computed_max_for_loan: computedMax,
    }),
    registered_at: now,
    created_at: now,
    updated_at: now,
  };

  try {
    let res;
    try {
      res = await db.insert(TABLES.MANDATE_REGISTRATIONS, copy);
    } catch (insErr) {
      if (String(insErr.message || '').includes('bank_account_fingerprint')) {
        delete copy.bank_account_fingerprint;
        res = await db.insert(TABLES.MANDATE_REGISTRATIONS, copy);
      } else {
        throw insErr;
      }
    }
    await db.update(TABLES.LOAN_APPLICATIONS, { mandate_status: 'registered', mandate_type: 'nach' }, 'id = ?', [applicationId]).catch(() => {});
    await recordCarryForward(userId, applicationId, {
      kind: 'mandate',
      source_application_id: reusable.loan_application_id || null,
      source_id: reusable.id,
      new_id: res?.insertId,
      umrn: reusable.umrn,
    });
    return res?.insertId;
  } catch (err) {
    console.warn(`[ReloanCarryForward] Mandate carry forward skipped:`, err.message);
    return null;
  }
}

// ==========================================
// Orchestration
// ==========================================

/**
 * Copy UAN, references and documents from the customer's previous leads into this lead.
 * Never throws — each part is attempted independently and failures are logged.
 */
async function carryForwardReloanData(userId, applicationId, options = {}) {
  const summary = { uan: null, references: null, documents: null, mandate: null, skipped: false };
  try {
    const app = await loadTargetApplication(applicationId);
    if (!app || Number(app.user_id) !== Number(userId)) {
      summary.skipped = true;
      return summary;
    }
  } catch (err) {
    console.error(`[ReloanCarryForward] Could not load application ${applicationId}:`, err.message);
    summary.skipped = true;
    return summary;
  }

  const parts = [
    ['uan', () => carryForwardUan(userId, applicationId)],
    ['references', () => carryForwardReferences(userId, applicationId)],
    ['documents', () => carryForwardDocuments(userId, applicationId, options)],
    ['mandate', () => carryForwardMandate(userId, applicationId)],
  ];
  for (const [key, run] of parts) {
    try {
      summary[key] = await run();
    } catch (err) {
      console.error(`[ReloanCarryForward] ${key} failed for application ${applicationId}:`, err.message);
      summary[key] = { error: err.message };
    }
  }

  // Phase C: score reloan doc/mandate reuse for fraud engine (non-blocking)
  try {
    const fraudDetectionService = require('../../../../services/fraud/fraudDetectionService');
    const docs = summary.documents || {};
    const reusedDocs =
      Number(docs.residenceProofs || 0) +
      Number(docs.otherDocuments || 0) +
      Number(docs.bankStatements || 0) +
      Number(docs.salarySlips || 0);
    await fraudDetectionService.evaluate({
      userId,
      loanApplicationId: applicationId,
      stage: 'submit',
      context: {
        reloanDocReuse: reusedDocs > 0,
        staffOverride: Boolean(summary.mandate),
      },
    });
    summary.fraudScored = true;
  } catch (fraudErr) {
    console.warn(`[ReloanCarryForward] fraud score skipped:`, fraudErr.message);
  }

  try {
    const { clearApplicationDetailCache } = require('../../../admin/services/applications/applicationCache');
    clearApplicationDetailCache(applicationId);
  } catch (_) {}

  return summary;
}

module.exports = {
  carryForwardUan,
  carryForwardReferences,
  autoVerifyMatchingReferences,
  recomputeCustomerReferenceStatus,
  carryForwardResidenceProofs,
  carryForwardDocuments,
  carryForwardMandate,
  carryForwardReloanData,
  resolveBestRecordedCallId,
  LOCKED_STATUSES,
};
