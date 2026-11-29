const db = require('../../../../config/database');
const TABLES = require('../../../../config/tables');
const { APPLICATION_STATUS } = require('../../../../config/constants');
const { assignLoanAccountNumber } = require('../../../../utils/identity/customerIdentity');
const { logApplicationStatusChange } = require('../../../loan/services/journey/statusAuditService');
const { recordAssignment, recordStageEvent } = require('../../../loan/services/journey/stageEventService');
const camService = require('../cam/camService');
const { toNum } = require('../cam/camCalculationEngine');
const {
  assertCamWritable,
  assertStatusIn,
  isOverrideRole,
  SUBMIT_FROM_STATUSES,
  RETURN_FROM_STATUSES,
  APPROVE_FROM_STATUSES,
} = require('../cam/camLock');
const {
  assertApplicationSubmitted,
  assertCanSubmitToUnderwriter,
  assertCanApprove,
} = require('./loanWorkflowGateService');

/** Positive CAM / loan amount only — treat 0 / empty as missing. */
function positiveAmount(...candidates) {
  for (const c of candidates) {
    const n = toNum(c);
    if (n != null && n > 0) return n;
  }
  return null;
}

function camRecommendedAmount(camOrParticulars) {
  const particulars = camOrParticulars?.particulars || camOrParticulars || {};
  return positiveAmount(particulars.loan_recommended);
}

/** CAM tenure — derived from the CM's disbursal / repay dates by the calc engine. */
function camTenureDays(camOrParticulars) {
  const particulars = camOrParticulars?.particulars || camOrParticulars || {};
  const days = toNum(particulars.tenure_days);
  if (days == null || days <= 0) return null;
  return Math.round(days);
}

/**
 * CAM tenure to persist on the application, or null when it would break the
 * product range that offerService.validateLoanParams later enforces.
 */
async function camTenureForApplication(camOrParticulars, application) {
  const days = camTenureDays(camOrParticulars);
  if (days == null) return null;
  const current = toNum(application?.tenure_days);
  if (current != null && Math.round(current) === days) return days;
  if (!application?.product_id) return days;

  try {
    const { getLoanTerms } = require('../../../../config/loanTermsDefaults');
    const terms = getLoanTerms();
    const min = toNum(terms.tenure_min_days);
    const max = toNum(terms.tenure_max_days);
    if ((min != null && days < min) || (max != null && days > max)) {
      console.warn(
        `[Workflow] CAM tenure ${days}d outside CAM default range for application ${application.id} — not written back`
      );
      return null;
    }
  } catch (err) {
    console.warn('[Workflow] Tenure range lookup failed:', err.message);
  }

  return days;
}

async function getAdminRole(adminId) {
  return db.query(
    `SELECT a.id, a.full_name, r.role_code, r.role_name
     FROM ${TABLES.ADMINS} a
     JOIN ${TABLES.ROLES} r ON a.role_id = r.id
     WHERE a.id = ?`,
    [adminId]
  );
}

async function getApplication(applicationId) {
  return db.query(
    `SELECT id, user_id, application_status, credit_assigned_to, underwriter_assigned_to,
            lead_id, loan_account_number, product_id, tenure_days,
            principal_amount, approved_amount, recommended_loan_amount,
            esign_status, esign_completed_at
     FROM ${TABLES.LOAN_APPLICATIONS}
     WHERE id = ?`,
    [applicationId]
  );
}

async function nextRoundNo(applicationId) {
  const row = await db.query(
    `SELECT MAX(round_no) AS round_no
     FROM ${TABLES.APPLICATION_REVIEW_ROUNDS}
     WHERE application_id = ?`,
    [applicationId]
  );
  return Number(row?.round_no || 0) + 1;
}

async function appendReviewRound(applicationId, payload) {
  const roundNo = payload.round_no || await nextRoundNo(applicationId);
  const result = await db.insert(TABLES.APPLICATION_REVIEW_ROUNDS, {
    application_id: applicationId,
    round_no: roundNo,
    from_role: payload.from_role || null,
    to_role: payload.to_role || null,
    action: payload.action,
    actor_admin_id: payload.actor_admin_id || null,
    actor_role: payload.actor_role || null,
    assignee_admin_id: payload.assignee_admin_id || null,
    remark: payload.remark || null,
    reason_code: payload.reason_code || null,
    required_document: payload.required_document || null,
    required_correction: payload.required_correction || null,
    cam_version_id: payload.cam_version_id || null,
    metadata: payload.metadata ? JSON.stringify(payload.metadata) : null,
  });
  return { id: result.insertId, round_no: roundNo };
}

async function saveCam(applicationId, payload, adminId) {
  const [admin, application, existingCam] = await Promise.all([
    getAdminRole(adminId),
    getApplication(applicationId),
    camService.getCamRow(applicationId),
  ]);
  if (!application) throw new Error('Application not found');
  assertApplicationSubmitted(application, 'edit or save CAM');

  const write = assertCamWritable(application, admin?.role_code, {
    overrideRemark: payload.override_remark || payload.overrideRemark,
    skipLock: Boolean(payload.skipCamLock),
  });

  let sideError = null;
  const side = Promise.all([
    nextRoundNo(applicationId),
    camTenureForApplication(payload, application),
  ]).catch((err) => {
    sideError = err;
    return [null, null];
  });

  const saved = await camService.saveCam(applicationId, payload, adminId, existingCam || null);
  const [roundNo, savedTenure] = await side;
  if (sideError) throw sideError;

  // Keep the application in step with the CAM so the Send offer panel does not
  // fall back to the customer's stale applied tenure / amount.
  try {
    const savedUpdate = {};
    const savedAmount = camRecommendedAmount(saved?.cam || payload);
    if (savedTenure != null && Math.round(Number(application.tenure_days) || 0) !== savedTenure) {
      savedUpdate.tenure_days = savedTenure;
    }
    if (savedAmount != null && Number(application.recommended_loan_amount) !== savedAmount) {
      savedUpdate.recommended_loan_amount = savedAmount;
    }
    if (Object.keys(savedUpdate).length) {
      await db.update(TABLES.LOAN_APPLICATIONS, savedUpdate, 'id = ?', [applicationId]);
    }
  } catch (err) {
    console.error('[Workflow] CAM write-back to application failed:', err.message);
  }

  await appendReviewRound(applicationId, {
    round_no: roundNo,
    action: write.override ? 'super_admin_cam_override' : 'cam_saved',
    actor_admin_id: adminId,
    actor_role: admin?.role_code,
    assignee_admin_id: null,
    remark: write.override
      ? (payload.override_remark || payload.overrideRemark)
      : (payload.maker_remarks || payload.decision_summary || 'CAM saved'),
    cam_version_id: saved.versionId,
    metadata: {
      version_no: saved.versionNo,
      override: Boolean(write.override),
      lock_kind: write.lock?.lockKind || null,
    },
  });

  if (write.override) {
    await logApplicationStatusChange({
      applicationId,
      previousStatus: application.application_status,
      newStatus: application.application_status,
      adminId,
      reason: payload.override_remark || payload.overrideRemark,
      metadata: {
        workflow_action: 'super_admin_cam_override',
        cam_version_id: saved.versionId,
      },
    });
  }

  return saved;
}

async function submitToUnderwriter(applicationId, adminId, payload = {}) {
  const admin = await getAdminRole(adminId);
  let application = await getApplication(applicationId);
  if (!application) throw new Error('Application not found');
  assertCanSubmitToUnderwriter(application, admin?.role_code);
  if (!isOverrideRole(admin?.role_code)) {
    assertStatusIn(application, SUBMIT_FROM_STATUSES, 'submit CAM to Underwriter');
  }
  assertCamWritable(application, admin?.role_code, {
    overrideRemark: payload.override_remark || payload.overrideRemark,
  });
  const saved = await camService.saveCam(applicationId, payload, adminId);
  await camService.markCamSubmitted(applicationId, saved.versionId, 'underwriter');

  const previousStatus = application.application_status;
  const recommendedAmount = positiveAmount(
    camRecommendedAmount(saved?.cam || payload),
    application.recommended_loan_amount,
    application.principal_amount
  );
  const submitTenure = await camTenureForApplication(saved?.cam || payload, application);
  const submitUpdate = {
    application_status: APPLICATION_STATUS.RECOMMENDED,
    admin_remarks: payload.maker_remarks || payload.decision_summary || 'Submitted to underwriter',
  };
  if (recommendedAmount != null) {
    submitUpdate.recommended_loan_amount = recommendedAmount;
  }
  if (submitTenure != null) {
    submitUpdate.tenure_days = submitTenure;
  }
  await db.update(
    TABLES.LOAN_APPLICATIONS,
    submitUpdate,
    'id = ?',
    [applicationId]
  );

  const { assignUnderwriterIfUnassigned, autoAssignUnderwriters } = require('../allocation/underwriterAllocationService');
  await assignUnderwriterIfUnassigned(applicationId, adminId).catch(() => { });
  await autoAssignUnderwriters(adminId).catch(() => { });
  application = await getApplication(applicationId);

  await logApplicationStatusChange({
    applicationId,
    previousStatus,
    newStatus: APPLICATION_STATUS.RECOMMENDED,
    adminId,
    reason: payload.maker_remarks || 'Submitted to underwriter',
    metadata: { workflow_action: 'submitted_to_underwriter', cam_version_id: saved.versionId },
  });

  const action = previousStatus === APPLICATION_STATUS.RETURNED_TO_CREDIT_MANAGER
    ? 'resubmitted_to_underwriter'
    : 'submitted_to_underwriter';

  await appendReviewRound(applicationId, {
    action,
    actor_admin_id: adminId,
    actor_role: admin?.role_code,
    from_role: 'credit_manager',
    to_role: 'underwriter',
    assignee_admin_id: application.underwriter_assigned_to || null,
    remark: payload.maker_remarks || payload.decision_summary || 'Submitted to underwriter',
    cam_version_id: saved.versionId,
    metadata: { version_no: saved.versionNo },
  });

  if (application.underwriter_assigned_to) {
    await recordAssignment({
      applicationId,
      stage: 'underwriter',
      ownerAdminId: application.underwriter_assigned_to,
      actorAdminId: adminId,
      toStatus: APPLICATION_STATUS.RECOMMENDED,
    }).catch(() => { });
  }

  return {
    success: true,
    status: APPLICATION_STATUS.RECOMMENDED,
    cam: saved.cam,
    versionId: saved.versionId,
  };
}

async function returnToCreditManager(applicationId, adminId, payload = {}) {
  const admin = await getAdminRole(adminId);
  const application = await getApplication(applicationId);
  if (!application) throw new Error('Application not found');
  assertApplicationSubmitted(application, 'return CAM to Credit Manager');
  const previousStatus = application.application_status;
  if (!isOverrideRole(admin?.role_code)) {
    assertStatusIn(application, RETURN_FROM_STATUSES, 'return CAM to Credit Manager');
  }
  const remark =
    payload.remark ||
    payload.checker_remarks ||
    payload.required_correction ||
    payload.required_document ||
    'Returned to Credit Manager';

  // Persist UW remark into CAM so CamTab banner + versions stay in sync
  let camVersionId = null;
  try {
    const existing = await camService.getCam(applicationId);
    const saved = await camService.saveCam(
      applicationId,
      {
        recommendation: existing?.recommendation,
        policy_notes: existing?.policy_notes,
        income_assessment: existing?.income_assessment,
        obligation_assessment: existing?.obligation_assessment,
        risk_assessment: payload.required_correction || existing?.risk_assessment,
        maker_remarks: existing?.maker_remarks,
        checker_remarks: remark,
        decision_summary: existing?.decision_summary,
        particulars: existing?.particulars || {},
      },
      adminId
    );
    camVersionId = saved.versionId;
  } catch (e) {
    console.error('[Workflow] persist CAM on UW return failed:', e.message);
  }

  // Preserve the existing Credit Manager who prepared/recommended this application
  let targetCmId = Number(application.credit_assigned_to || 0) || null;

  // Fallback: if application.credit_assigned_to was missing, find the last CM from review rounds / allocation history
  if (!targetCmId) {
    const lastCmRound = await db.query(
      `SELECT actor_admin_id FROM ${TABLES.APPLICATION_REVIEW_ROUNDS}
       WHERE application_id = ? AND from_role = 'credit_manager' AND actor_admin_id IS NOT NULL
       ORDER BY round_no DESC, id DESC LIMIT 1`,
      [applicationId]
    ).catch(() => null);

    if (lastCmRound?.actor_admin_id) {
      targetCmId = Number(lastCmRound.actor_admin_id);
    } else {
      const lastHistory = await db.query(
        `SELECT new_admin_id FROM ${TABLES.CREDIT_ALLOCATION_HISTORY}
         WHERE loan_application_id = ? AND new_admin_id IS NOT NULL
         ORDER BY id DESC LIMIT 1`,
        [applicationId]
      ).catch(() => null);
      if (lastHistory?.new_admin_id) {
        targetCmId = Number(lastHistory.new_admin_id);
      }
    }
  }

  // Verify target CM is active
  if (targetCmId) {
    const cmAdmin = await db.query(
      `SELECT a.id FROM ${TABLES.ADMINS} a
       JOIN ${TABLES.ROLES} r ON a.role_id = r.id
       WHERE a.id = ? AND a.status = 'active' AND r.role_code = 'credit_manager'`,
      [targetCmId]
    ).catch(() => null);
    if (!cmAdmin?.id) {
      targetCmId = null;
    }
  }

  const assignedAt = targetCmId ? (application.credit_assigned_at || new Date()) : null;
  const previous = String(previousStatus || '').toLowerCase();
  const recallingOffer =
    previous === APPLICATION_STATUS.OFFER_SENT || previous === APPLICATION_STATUS.OFFER_REJECTED;
  const recallRemark = recallingOffer
    ? previous === APPLICATION_STATUS.OFFER_REJECTED
      ? `${remark} | Customer offer rejected — returned to Credit Manager for CAM correction`
      : `${remark} | Offer recalled — returned to Credit Manager for CAM correction`
    : remark;

  const statusPatch = {
    application_status: APPLICATION_STATUS.RETURNED_TO_CREDIT_MANAGER,
    admin_remarks: recallRemark,
    returned_to_credit_at: new Date(),
    credit_bucket: 'sanctional',
    credit_assigned_to: targetCmId,
    credit_assigned_at: assignedAt,
  };
  if (recallingOffer) {
    // Invalidate customer-facing offer so accept/esign cannot continue on the old terms.
    statusPatch.offer_sent_at = null;
    statusPatch.offer_accepted_at = null;
    statusPatch.internal_status = APPLICATION_STATUS.RETURNED_TO_CREDIT_MANAGER;
    statusPatch.customer_status = APPLICATION_STATUS.RETURNED_TO_CREDIT_MANAGER;
  }

  await db.update(
    TABLES.LOAN_APPLICATIONS,
    statusPatch,
    'id = ?',
    [applicationId]
  );
  await logApplicationStatusChange({
    applicationId,
    previousStatus,
    newStatus: APPLICATION_STATUS.RETURNED_TO_CREDIT_MANAGER,
    adminId,
    reason: recallRemark,
    metadata: {
      workflow_action: 'returned_to_credit_manager',
      offer_recalled: recallingOffer,
      required_document: payload.required_document || null,
      required_correction: payload.required_correction || null,
      reason_code: payload.reason_code || null,
      cam_version_id: camVersionId,
    },
  });
  await appendReviewRound(applicationId, {
    action: 'returned_to_credit_manager',
    actor_admin_id: adminId,
    actor_role: admin?.role_code,
    from_role: 'underwriter',
    to_role: 'credit_manager',
    assignee_admin_id: targetCmId,
    remark,
    reason_code: payload.reason_code || null,
    required_document: payload.required_document || null,
    required_correction: payload.required_correction || null,
    cam_version_id: camVersionId,
  });

  if (targetCmId) {
    await recordAssignment({
      applicationId,
      stage: 'credit_manager',
      ownerAdminId: targetCmId,
      actorAdminId: adminId,
      toStatus: APPLICATION_STATUS.RETURNED_TO_CREDIT_MANAGER,
    }).catch(() => { });
  } else {
    // Only auto-assign if there was no active CM already assigned to this case
    const { assignCreditManagerOnSubmit } = require('../allocation/creditAllocationService');
    await assignCreditManagerOnSubmit(applicationId, adminId).catch((e) =>
      console.error('[CreditAssign] assign after return to CM failed:', e.message)
    );
  }

  return { success: true, status: APPLICATION_STATUS.RETURNED_TO_CREDIT_MANAGER, assignedTo: targetCmId };
}

async function approveByUnderwriter(applicationId, adminId, payload = {}) {
  const admin = await getAdminRole(adminId);
  const application = await getApplication(applicationId);
  if (!application) throw new Error('Application not found');
  assertCanApprove(application, admin?.role_code);
  const previousStatus = application.application_status;
  if (!isOverrideRole(admin?.role_code)) {
    assertStatusIn(application, APPROVE_FROM_STATUSES, 'approve CAM');
  }
  const remark = payload.remark || payload.checker_remarks || 'Approved by underwriter';

  let camVersionId = null;
  let existingCam = null;
  try {
    existingCam = await camService.getCam(applicationId);
    const saved = await camService.saveCam(
      applicationId,
      {
        recommendation: existingCam?.recommendation || 'APPROVE',
        policy_notes: existingCam?.policy_notes,
        income_assessment: existingCam?.income_assessment,
        obligation_assessment: existingCam?.obligation_assessment,
        risk_assessment: existingCam?.risk_assessment,
        maker_remarks: existingCam?.maker_remarks,
        checker_remarks: remark,
        decision_summary: existingCam?.decision_summary || remark,
        particulars: existingCam?.particulars || {},
      },
      adminId
    );
    camVersionId = saved.versionId;
  } catch (e) {
    console.error('[Workflow] persist CAM on UW approve failed:', e.message);
  }

  const sanctionedAmount = positiveAmount(
    camRecommendedAmount(existingCam),
    application.recommended_loan_amount,
    application.approved_amount,
    application.principal_amount
  );
  const sanctionedTenure = await camTenureForApplication(existingCam, application);
  const approveUpdate = {
    application_status: APPLICATION_STATUS.APPROVED,
    admin_remarks: remark,
    uw_decision_at: new Date(),
    approved_at: new Date(),
  };
  if (sanctionedAmount != null) {
    approveUpdate.approved_amount = sanctionedAmount;
    if (!positiveAmount(application.recommended_loan_amount)) {
      approveUpdate.recommended_loan_amount = sanctionedAmount;
    }
  }
  if (sanctionedTenure != null) {
    approveUpdate.tenure_days = sanctionedTenure;
  }

  await db.update(
    TABLES.LOAN_APPLICATIONS,
    approveUpdate,
    'id = ?',
    [applicationId]
  );
  await logApplicationStatusChange({
    applicationId,
    previousStatus,
    newStatus: APPLICATION_STATUS.APPROVED,
    adminId,
    reason: remark,
    metadata: { workflow_action: 'underwriter_approved', cam_version_id: camVersionId },
  });
  const lan = await assignLoanAccountNumber(applicationId);
  await appendReviewRound(applicationId, {
    action: 'underwriter_approved',
    actor_admin_id: adminId,
    actor_role: admin?.role_code,
    from_role: 'underwriter',
    to_role: 'operations',
    assignee_admin_id: null,
    remark,
    cam_version_id: camVersionId,
    metadata: { loan_account_number: lan },
  });
  await recordStageEvent({
    applicationId,
    stage: 'underwriter',
    eventType: 'completed',
    fromStatus: previousStatus,
    toStatus: APPLICATION_STATUS.APPROVED,
    ownerAdminId: application.underwriter_assigned_to || adminId,
    actorAdminId: adminId,
    metadata: { workflow_action: 'underwriter_approved', loan_account_number: lan },
  }).catch(() => { });
  return { success: true, status: APPLICATION_STATUS.APPROVED, loan_account_number: lan };
}

async function reassignCreditManager(applicationId, newAdminId, actorAdminId, options = {}) {
  const actorRole = options.actorRole || (await getAdminRole(actorAdminId))?.role_code;
  let previousOwnerId = options.previousOwnerId;
  if (previousOwnerId == null || !options.skipUpdate) {
    const application = await getApplication(applicationId);
    if (!application) throw new Error('Application not found');
    if (previousOwnerId == null) previousOwnerId = application.credit_assigned_to;
  }
  if (!options.skipUpdate) {
    await db.update(
      TABLES.LOAN_APPLICATIONS,
      { credit_assigned_to: newAdminId, credit_assigned_at: new Date() },
      'id = ?',
      [applicationId]
    );
  }
  await appendReviewRound(applicationId, {
    action: 'credit_manager_reassigned',
    actor_admin_id: actorAdminId,
    actor_role: actorRole,
    from_role: 'credit_manager',
    to_role: 'credit_manager',
    assignee_admin_id: newAdminId,
    remark: 'Credit Manager reassigned',
    metadata: { previous_credit_assigned_to: previousOwnerId },
  });
  return { success: true };
}

async function reassignUnderwriter(applicationId, newAdminId, actorAdminId, options = {}) {
  const admin = await getAdminRole(actorAdminId);
  const application = await getApplication(applicationId);
  if (!application) throw new Error('Application not found');
  const previousOwnerId = options.previousOwnerId != null ? options.previousOwnerId : application.underwriter_assigned_to;
  if (!options.skipUpdate) {
    await db.update(
      TABLES.LOAN_APPLICATIONS,
      { underwriter_assigned_to: newAdminId, underwriter_assigned_at: new Date() },
      'id = ?',
      [applicationId]
    );
  }
  await appendReviewRound(applicationId, {
    action: 'underwriter_reassigned',
    actor_admin_id: actorAdminId,
    actor_role: admin?.role_code,
    from_role: 'underwriter',
    to_role: 'underwriter',
    assignee_admin_id: newAdminId,
    remark: 'Underwriter reassigned',
    metadata: { previous_underwriter_assigned_to: previousOwnerId },
  });
  return { success: true };
}

async function recordDocumentUpdate(applicationId, adminId, payload = {}) {
  const admin = await getAdminRole(adminId);
  const application = await getApplication(applicationId);
  const roundNo = await nextRoundNo(applicationId);
  await appendReviewRound(applicationId, {
    round_no: roundNo,
    action: 'document_updated',
    actor_admin_id: adminId,
    actor_role: admin?.role_code,
    from_role: admin?.role_code,
    to_role: application?.underwriter_assigned_to ? 'underwriter' : null,
    assignee_admin_id: application?.underwriter_assigned_to || null,
    remark: payload.remark || 'Documents updated',
    required_document: payload.required_document || null,
    required_correction: payload.required_correction || null,
  });
}

async function getWorkflowHistory(applicationId, options = {}) {
  const limit = Math.min(200, Math.max(1, parseInt(options.limit || 20, 10)));
  const rows = await db.queryAll(
    `SELECT rr.id, rr.application_id, rr.action, rr.created_at, rr.remark,
            rr.reason_code, rr.required_document, rr.required_correction,
            rr.actor_admin_id, rr.actor_role, rr.from_role, rr.to_role,
            actor.full_name AS actor_name,
            role.role_name AS actor_role_name
     FROM ${TABLES.APPLICATION_REVIEW_ROUNDS} rr
     LEFT JOIN ${TABLES.ADMINS} actor ON actor.id = rr.actor_admin_id
     LEFT JOIN ${TABLES.ROLES} role ON role.id = actor.role_id
     WHERE rr.application_id = ?
     ORDER BY rr.created_at DESC, rr.id DESC
     LIMIT ?`,
    [applicationId, limit]
  );
  return rows || [];
}

async function healReturnedCreditManagerAssignments() {
  try {
    // 1. Restore from review rounds (the CM who submitted to Underwriter)
    await db.query(`
      UPDATE ${TABLES.LOAN_APPLICATIONS} la
      JOIN (
        SELECT arr.application_id, arr.actor_admin_id
        FROM ${TABLES.APPLICATION_REVIEW_ROUNDS} arr
        JOIN (
          SELECT application_id, MAX(id) AS max_id
          FROM ${TABLES.APPLICATION_REVIEW_ROUNDS}
          WHERE from_role = 'credit_manager' AND actor_admin_id IS NOT NULL
          GROUP BY application_id
        ) latest ON arr.id = latest.max_id
        JOIN ${TABLES.ADMINS} a ON a.id = arr.actor_admin_id AND a.status = 'active'
        JOIN ${TABLES.ROLES} r ON a.role_id = r.id AND r.role_code = 'credit_manager'
      ) cm_source ON cm_source.application_id = la.id
      SET la.credit_assigned_to = cm_source.actor_admin_id,
          la.credit_assigned_at = COALESCE(la.credit_assigned_at, NOW()),
          la.credit_bucket = 'sanctional'
      WHERE la.application_status = 'returned_to_credit_manager'
        AND (la.credit_assigned_to IS NULL OR la.credit_assigned_to = 0)
    `);

    // 2. Fallback: restore from credit allocation history
    await db.query(`
      UPDATE ${TABLES.LOAN_APPLICATIONS} la
      JOIN (
        SELECT cah.loan_application_id, cah.new_admin_id
        FROM ${TABLES.CREDIT_ALLOCATION_HISTORY} cah
        JOIN (
          SELECT loan_application_id, MAX(id) AS max_id
          FROM ${TABLES.CREDIT_ALLOCATION_HISTORY}
          WHERE new_admin_id IS NOT NULL
          GROUP BY loan_application_id
        ) latest ON cah.id = latest.max_id
        JOIN ${TABLES.ADMINS} a ON a.id = cah.new_admin_id AND a.status = 'active'
        JOIN ${TABLES.ROLES} r ON a.role_id = r.id AND r.role_code = 'credit_manager'
      ) hist_source ON hist_source.loan_application_id = la.id
      SET la.credit_assigned_to = hist_source.new_admin_id,
          la.credit_assigned_at = COALESCE(la.credit_assigned_at, NOW()),
          la.credit_bucket = 'sanctional'
      WHERE la.application_status = 'returned_to_credit_manager'
        AND (la.credit_assigned_to IS NULL OR la.credit_assigned_to = 0)
    `);
  } catch (err) {
    console.error('[Workflow] healReturnedCreditManagerAssignments failed:', err.message);
  }
}

module.exports = {
  saveCam,
  submitToUnderwriter,
  returnToCreditManager,
  approveByUnderwriter,
  reassignCreditManager,
  reassignUnderwriter,
  recordDocumentUpdate,
  getWorkflowHistory,
  healReturnedCreditManagerAssignments,
};
