/**
 * Runs full BRE only after credit/ops completes PAN + eKYC + bank + selfie gates.
 */
const db = require('../../../config/database');
const TABLES = require('../../../config/tables');
const { getDbTimestamp } = require('../../../utils/common/helpers');
const breService = require('./breservice');

function _gatesFromRows(profile, kyc, bank, selfie, pan) {
  const panRecordValid =
    String(pan?.status || '').toLowerCase() === 'valid' &&
    Boolean(pan?.pan_number) &&
    Boolean(profile?.pancard) &&
    String(pan.pan_number).toUpperCase() === String(profile.pancard).toUpperCase();
  const panOk =
    profile?.pancard_verified == 1 || profile?.pancard_verified === true || panRecordValid;
  const ekycOk = ['verified', 'success', 'completed'].includes(
    String(kyc?.verification_status || '').toLowerCase()
  );
  const bankOk =
    bank?.is_verified == 1 ||
    bank?.is_manual_verified == 1 ||
    String(bank?.penny_drop_status || '').toLowerCase() === 'success';
  const selfieOk =
    String(selfie?.face_match_status || '').toLowerCase() === 'matched' &&
    (selfie?.liveness_check == 1 || selfie?.liveness_check === true);

  return {
    panOk,
    ekycOk,
    bankOk,
    selfieOk,
    complete: panOk && ekycOk && bankOk && selfieOk,
  };
}

async function getUanGateOk(applicationId) {
  if (!applicationId) return false;
  try {
    const row = await db.query(
      `SELECT id FROM tbl_uan_verifications
       WHERE application_id = ? AND status = 'success'
       ORDER BY id DESC
       LIMIT 1`,
      [applicationId]
    );
    return Boolean(row?.id);
  } catch (err) {
    if (err?.code === 'ER_NO_SUCH_TABLE') return false;
    throw err;
  }
}

async function getStaffVerificationGates(userId, applicationId = null) {
  const [profile, kyc, bank, selfie, pan, uanOk] = await Promise.all([
    db.select(TABLES.USER_PROFILES, 'pancard, pancard_verified', 'user_id = ?', [userId]),
    db.select(TABLES.EKYC_VERIFICATIONS, 'verification_status', 'user_id = ?', [userId]),
    db.select(
      TABLES.DISBURSAL_BANK_DETAILS,
      'penny_drop_status, is_verified, is_manual_verified',
      'user_id = ? AND is_primary = 1',
      [userId]
    ),
    db.query(
      `SELECT face_match_status, liveness_check
       FROM tbl_selfie_uploads
       WHERE user_id = ?
       ORDER BY id DESC
       LIMIT 1`,
      [userId]
    ),
    db.select(
      TABLES.PAN_VERIFICATIONS,
      'status, pan_number',
      'user_id = ? ORDER BY id DESC LIMIT 1',
      [userId]
    ),
    applicationId != null ? getUanGateOk(applicationId) : Promise.resolve(undefined),
  ]);

  const gates = _gatesFromRows(profile, kyc, bank, selfie, pan);
  // uanOk is recommend-only — not part of `complete` (BRE auto-run stays KYC-four only).
  if (applicationId != null) {
    gates.uanOk = uanOk;
  }
  return gates;
}

/**
 * Auto-run BRE when all staff verification gates pass (credit manager workflow).
 */
async function tryAutoEvaluateAfterStaffVerifications(userId, applicationId, options = {}) {
  if (!userId || !applicationId) {
    return { ran: false, reason: 'missing_ids' };
  }

  const gates = await getStaffVerificationGates(userId);
  if (!gates.complete) {
    return { ran: false, reason: 'pending_verifications', gates };
  }

  if (!options.force) {
    const recent = await db.select(
      TABLES.BRE_EVALUATIONS,
      'id, overall_decision, approval_score',
      'loan_application_id = ? ORDER BY evaluated_at DESC LIMIT 1',
      [applicationId]
    );
    if (recent && options.skipIfExists) {
      return { ran: false, reason: 'evaluation_exists', gates, existing: recent };
    }
  }

  const evaluation = await breService.evaluateAndSave(
    userId,
    applicationId,
    options.ruleType || 'approval'
  );

  await db.update(
    TABLES.LOAN_APPLICATIONS,
    {
      bre_decision: evaluation.overall_decision,
      bre_approval_score: evaluation.approval_score,
      bre_risk_score: evaluation.risk_score,
      updated_at: getDbTimestamp()
    },
    'id = ?',
    [applicationId]
  );

  return { ran: true, gates, evaluation };
}

const { buildRecommendGateError } = require('./recommendGateMessages');

/**
 * Enforce PAN + eKYC + bank + selfie + legacy BRE + credit-decision BRE before recommend / approve / send offer.
 * Super admin may bypass (emergency override).
 * @param {object} [options]
 * @param {boolean} [options.skipBreAndCreditReject] - After UW sanction, allow send-offer despite missing BRE / REJECTED credit.
 */
async function assertStaffDecisionGates(userId, applicationId, roleCode, options = {}) {
  if (roleCode === 'super_admin' || roleCode === 'org_admin') return;

  const gates = await getStaffVerificationGates(userId, applicationId);
  const gateError = buildRecommendGateError(gates);
  if (gateError) {
    throw new Error(gateError);
  }

  if (options.skipBreAndCreditReject) {
    return;
  }

  const bre = await db.select(
    TABLES.BRE_EVALUATIONS,
    'overall_decision',
    'loan_application_id = ? ORDER BY created_at DESC LIMIT 1',
    [applicationId]
  );
  if (!bre) {
    throw new Error(
      'Risk engine (BRE) has not run yet. Complete PAN, Aadhaar, bank, and selfie verification first — BRE runs automatically when all checks pass.'
    );
  }

  // Credit-decision graph (CRIF + T0–T6) must have a terminal verdict
  let creditRun = null;
  try {
    creditRun = await db.query(
      `SELECT final_verdict FROM tbl_bre_credit_runs
       WHERE loan_application_id = ?
       ORDER BY id DESC LIMIT 1`,
      [applicationId]
    );
  } catch (err) {
    if (err?.code === 'ER_NO_SUCH_TABLE') {
      throw new Error(
        'Credit check has not run yet. Click Run credit check before recommending or approving.'
      );
    }
    throw err;
  }

  const verdict = String(creditRun?.final_verdict || '').toUpperCase();
  const terminalOk = [
    'PRE_APPROVED',
    'APPROVED',
    'MANUAL_REVIEW',
    'REJECTED',
    'AA_CONSENT_TIMEOUT',
  ];
  if (!verdict || !terminalOk.includes(verdict)) {
    if (verdict === 'AWAITING_AA_CONSENT') {
      throw new Error(
        'Credit check is waiting for bank (AA) consent. Complete or resume the credit check before recommending.'
      );
    }
    throw new Error(
      'Credit check has not run yet. Click Run credit check before recommending or approving.'
    );
  }

  if (verdict === 'REJECTED' || verdict === 'AA_CONSENT_TIMEOUT') {
    throw new Error(
      verdict === 'REJECTED'
        ? 'BRE credit check says not eligible (REJECTED). You cannot recommend or approve — choose Reject instead.'
        : 'Bank consent timed out. Re-run credit check or reject — recommend / approve is blocked.'
    );
  }

  if (process.env.UW_STAFF_GATE_ENABLED === 'true') {
    let uw = null;
    try {
      uw = await db.query(
        `SELECT outcome FROM ${TABLES.UW_DECISIONS}
         WHERE loan_application_id = ? AND mode = 'ACTIVE'
         ORDER BY id DESC LIMIT 1`,
        [applicationId]
      );
    } catch (err) {
      if (err?.code === 'ER_NO_SUCH_TABLE' || err?.code === 'ER_BAD_FIELD_ERROR') {
        console.error('[UW] Staff gate skipped so existing approval can continue:', err.message);
        return;
      }
      throw err;
    }
    const uwOutcome = String(uw?.outcome || '').toUpperCase();
    if (uwOutcome !== 'APPROVE' && uwOutcome !== 'APPROVE_REDUCED') {
      throw new Error(
        'Payday underwriting has not approved this application. Run underwriting and resolve the decision before recommending or approving.'
      );
    }
  }
}

module.exports = {
  getStaffVerificationGates,
  getUanGateOk,
  tryAutoEvaluateAfterStaffVerifications,
  assertStaffDecisionGates,
};
