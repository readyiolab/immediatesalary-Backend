/**
 * Payments waiting for a checker: staff collection punches, customer proofs, penalty waivers.
 * Feeds the header bell for approver roles, so every query is index-backed and LIMITed.
 */

const db = require('../../../config/database');
const TABLES = require('../../../config/tables');
const s3Service = require('../../../services/infra/s3Service');
const { sendToRole } = require('../../../utils/infra/socket');

const APPROVER_ROLES = ['super_admin', 'org_admin', 'operations_manager'];
const ROW_LIMIT = 8;
const CACHE_TTL_MS = 15 * 1000;
const APPROVALS_CHANGED_EVENT = 'PAYMENT_APPROVALS_CHANGED';

let cached = null; // { value, expiresAt }
let inflight = null;

// A customer proof already turned into a pending punch is shown once, as the punch
const PROOF_WHERE = `r.status = 'under_review'
  AND r.screenshot_path IS NOT NULL AND r.screenshot_path <> ''
  AND NOT EXISTS (
    SELECT 1 FROM ${TABLES.COLLECTION_PUNCHES} cp
    WHERE cp.repayment_id = r.id AND cp.status = 'pending_approval'
  )`;

function toAccessibleUrl(value) {
  if (!value) return null;
  try {
    return s3Service.resolveAccessibleUrl(value) || value;
  } catch {
    return value;
  }
}

function toNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

async function loadSummary() {
  const [
    punchCountRow,
    punchRows,
    proofCountRow,
    proofRows,
    waiverCountRow,
    waiverRows,
  ] = await Promise.all([
    db.query(
      `SELECT COUNT(*) AS total FROM ${TABLES.COLLECTION_PUNCHES} WHERE status = 'pending_approval'`
    ),
    db.queryAll(
      `SELECT cp.id, cp.loan_application_id, cp.repayment_id, cp.collected_amount, cp.reference_amount,
              cp.collection_type, cp.payment_mode, cp.reference_no, cp.proof_url, cp.requested_at,
              la.loan_account_number, la.lead_id, up.full_name AS borrower_name, req.full_name AS requested_by_name
       FROM ${TABLES.COLLECTION_PUNCHES} cp
       JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = cp.loan_application_id
       LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = la.user_id
       LEFT JOIN ${TABLES.ADMINS} req ON req.id = cp.requested_by
       WHERE cp.status = 'pending_approval'
       ORDER BY cp.requested_at DESC
       LIMIT ${ROW_LIMIT}`
    ),
    db.query(`SELECT COUNT(*) AS total FROM ${TABLES.REPAYMENTS} r WHERE ${PROOF_WHERE}`),
    db.queryAll(
      `SELECT r.id, r.loan_application_id, r.emi_number, r.amount, r.utr_number, r.screenshot_path,
              r.payment_date, r.created_at,
              la.loan_account_number, la.lead_id, up.full_name AS borrower_name
       FROM ${TABLES.REPAYMENTS} r
       JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = r.loan_application_id
       LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = la.user_id
       WHERE ${PROOF_WHERE}
       ORDER BY r.created_at DESC
       LIMIT ${ROW_LIMIT}`
    ),
    db.query(
      `SELECT COUNT(*) AS total FROM ${TABLES.PENALTY_WAIVERS} WHERE status = 'pending_approval'`
    ),
    db.queryAll(
      `SELECT pw.id, pw.loan_application_id, pw.agreed_settlement_amount, pw.waiver_amount,
              pw.outstanding_amount, pw.approval_proof_url, pw.requested_by_admin, pw.created_at,
              pw.updated_at, la.loan_account_number, la.lead_id,
              up.full_name AS borrower_name, req.full_name AS requested_by_name
       FROM ${TABLES.PENALTY_WAIVERS} pw
       JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = pw.loan_application_id
       LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = la.user_id
       LEFT JOIN ${TABLES.ADMINS} req ON req.id = pw.requested_by_admin
       WHERE pw.status = 'pending_approval'
       ORDER BY COALESCE(pw.updated_at, pw.created_at) DESC
       LIMIT ${ROW_LIMIT}`
    ),
  ]);

  const punches = (punchRows || []).map((p) => ({
    kind: 'punch',
    id: p.id,
    applicationId: p.loan_application_id,
    repaymentId: p.repayment_id,
    accountRef: p.loan_account_number || p.lead_id || null,
    name: p.borrower_name || null,
    loanNo: p.loan_account_number || p.lead_id || null,
    amount: toNumber(p.collected_amount || p.reference_amount),
    type: p.collection_type || null,
    mode: p.payment_mode || null,
    ref: p.reference_no || null,
    proofUrl: toAccessibleUrl(p.proof_url),
    by: p.requested_by_name || null,
    requestedByAdminId: null,
    at: p.requested_at || null,
  }));

  const proofs = (proofRows || []).map((r) => ({
    kind: 'proof',
    id: r.id,
    applicationId: r.loan_application_id,
    repaymentId: r.id,
    accountRef: r.loan_account_number || r.lead_id || null,
    name: r.borrower_name || null,
    loanNo: r.loan_account_number || r.lead_id || null,
    amount: toNumber(r.amount),
    emiNumber: r.emi_number ?? null,
    mode: null,
    ref: r.utr_number || null,
    proofUrl: toAccessibleUrl(r.screenshot_path),
    by: 'Customer',
    requestedByAdminId: null,
    at: r.payment_date || r.created_at || null,
  }));

  const waivers = (waiverRows || []).map((w) => ({
    kind: 'waiver',
    id: w.id,
    applicationId: w.loan_application_id,
    repaymentId: null,
    accountRef: w.loan_account_number || w.lead_id || null,
    name: w.borrower_name || null,
    loanNo: w.loan_account_number || w.lead_id || null,
    amount: toNumber(w.agreed_settlement_amount),
    waiverAmount: toNumber(w.waiver_amount),
    outstandingAmount: toNumber(w.outstanding_amount),
    type: 'penalty_waiver',
    mode: null,
    ref: null,
    proofUrl: toAccessibleUrl(w.approval_proof_url),
    by: w.requested_by_name || null,
    requestedByAdminId: w.requested_by_admin != null ? Number(w.requested_by_admin) : null,
    at: w.updated_at || w.created_at || null,
  }));

  const items = [...punches, ...proofs, ...waivers]
    .sort((a, b) => new Date(b.at || 0).getTime() - new Date(a.at || 0).getTime())
    .slice(0, ROW_LIMIT * 2);

  const punchCount = toNumber(punchCountRow?.total);
  const proofCount = toNumber(proofCountRow?.total);
  const waiverCount = toNumber(waiverCountRow?.total);
  return {
    total: punchCount + proofCount + waiverCount,
    punchCount,
    proofCount,
    waiverCount,
    items,
  };
}

async function getApprovalSummary({ force = false } = {}) {
  const now = Date.now();
  if (!force && cached && cached.expiresAt > now) return cached.value;
  if (inflight) return inflight;

  inflight = loadSummary()
    .then((value) => {
      cached = { value, expiresAt: Date.now() + CACHE_TTL_MS };
      return value;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

function bustApprovalSummary() {
  cached = null;
}

/** Call after anything that adds or resolves a payment awaiting approval. Never throws. */
function notifyApprovalsChanged() {
  try {
    bustApprovalSummary();
    const payload = { at: Date.now() };
    APPROVER_ROLES.forEach((role) => sendToRole(role, APPROVALS_CHANGED_EVENT, payload));
  } catch (err) {
    console.warn('[approvalSummary] notify failed:', err.message);
  }
}

module.exports = {
  getApprovalSummary,
  bustApprovalSummary,
  notifyApprovalsChanged,
  APPROVALS_CHANGED_EVENT,
};
