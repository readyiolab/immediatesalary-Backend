/**
 * Application stage-event audit trail.
 * Reporting (CM / Telecaller / UW / Ops / funnel / journey) reads these events.
 */
const db = require('../../../../config/database');
const TABLES = require('../../../../config/tables');
const {
  STAGE_LABELS,
  stageForStatus,
  nextActionForStatus,
  ownerColumnForStage,
} = require('./reportStageMap');
const {
  currentOwnerName,
  currentOwnerId,
  synthesizeJourneyStages,
  buildJourneyStages,
} = require('./journeyTimelineHelpers');
const { publicLoanRef } = require('../../../../utils/identity/customerIdentity');

const STAGE_EVENTS = TABLES.APPLICATION_STAGE_EVENTS || 'tbl_application_stage_events';

function actorType({ adminId, userId }) {
  if (adminId) return 'admin';
  if (userId) return 'user';
  return 'system';
}

async function recordStageEvent({
  applicationId,
  stage,
  eventType,
  fromStatus = null,
  toStatus = null,
  ownerAdminId = null,
  previousOwnerAdminId = null,
  actorAdminId = null,
  actorUserId = null,
  durationSeconds = null,
  metadata = null,
  occurredAt = null,
}) {
  if (!applicationId || !stage || !eventType) return false;
  try {
    await db.insert(STAGE_EVENTS, {
      application_id: applicationId,
      stage,
      event_type: eventType,
      from_status: fromStatus || null,
      to_status: toStatus || null,
      owner_admin_id: ownerAdminId || null,
      previous_owner_admin_id: previousOwnerAdminId || null,
      actor_admin_id: actorAdminId || null,
      actor_user_id: actorUserId || null,
      actor_type: actorType({ adminId: actorAdminId, userId: actorUserId }),
      occurred_at: occurredAt || new Date(),
      duration_seconds: durationSeconds == null ? null : durationSeconds,
      metadata: metadata ? JSON.stringify(metadata) : null,
    });
    return true;
  } catch (err) {
    console.error('[StageEvent] insert failed:', err.message);
    return false;
  }
}

async function lastOpenEvent(applicationId, stage) {
  return db.query(
    `SELECT id, occurred_at, owner_admin_id
     FROM ${STAGE_EVENTS}
     WHERE application_id = ? AND stage = ? AND event_type IN ('entered', 'assigned', 'reassigned')
     ORDER BY occurred_at DESC, id DESC
     LIMIT 1`,
    [applicationId, stage]
  );
}

function secondsSince(from) {
  if (!from) return null;
  const t = new Date(from).getTime();
  if (Number.isNaN(t)) return null;
  return Math.max(0, Math.round((Date.now() - t) / 1000));
}

async function closeStage(applicationId, stage, payload = {}) {
  const open = await lastOpenEvent(applicationId, stage);
  return recordStageEvent({
    applicationId,
    stage,
    eventType: payload.eventType || 'exited',
    fromStatus: payload.fromStatus,
    toStatus: payload.toStatus,
    ownerAdminId: payload.ownerAdminId || open?.owner_admin_id || null,
    previousOwnerAdminId: payload.previousOwnerAdminId,
    actorAdminId: payload.actorAdminId,
    actorUserId: payload.actorUserId,
    durationSeconds: secondsSince(open?.occurred_at),
    metadata: payload.metadata,
  });
}

async function loadOwners(applicationId) {
  return db.select(
    TABLES.LOAN_APPLICATIONS,
    'id, application_status, assigned_to, credit_assigned_to, underwriter_assigned_to, ops_assigned_to, admin_remarks',
    'id = ?',
    [applicationId]
  );
}

function ownerForStage(app, stage) {
  const col = ownerColumnForStage(stage);
  return app ? Number(app[col] || 0) || null : null;
}

/** Prefer stage assignee; if empty and an admin acted, attribute ownership to that admin. */
function resolveStageOwnerAdminId(app, stage, adminId) {
  const assigned = ownerForStage(app, stage);
  if (assigned) return assigned;
  if (
    adminId &&
    ['video_verified', 'operations', 'esign', 'emandate'].includes(stage)
  ) {
    return Number(adminId) || null;
  }
  return null;
}

async function recordFromStatusChange({
  applicationId,
  previousStatus,
  newStatus,
  adminId = null,
  userId = null,
  reason = null,
  metadata = null,
}) {
  if (!applicationId || !newStatus) return false;
  const app = await loadOwners(applicationId).catch(() => null);
  const fromStage = stageForStatus(previousStatus, { assignedTo: app?.assigned_to });
  const toStage = stageForStatus(newStatus, { assignedTo: app?.assigned_to });
  const rejected = ['rejected', 'offer_rejected', 'cancelled'].includes(String(newStatus));
  const payload = {
    fromStatus: previousStatus,
    toStatus: newStatus,
    actorAdminId: adminId,
    actorUserId: userId,
    metadata: { reason, ...(metadata || {}) },
  };

  if (rejected) {
    await closeStage(applicationId, fromStage, {
      ...payload,
      eventType: 'rejected',
      ownerAdminId: resolveStageOwnerAdminId(app, fromStage, adminId),
    });
    return true;
  }

  if (fromStage && fromStage !== toStage) {
    await closeStage(applicationId, fromStage, {
      ...payload,
      ownerAdminId: resolveStageOwnerAdminId(app, fromStage, adminId),
    });
  }

  const extraCompleted = [];
  if (newStatus === 'offer_sent') extraCompleted.push('offer_sent');
  if (newStatus === 'offer_accepted' || newStatus === 'video_declaration_pending' || newStatus === 'video_declaration_submitted') {
    extraCompleted.push('offer_accepted');
  }
  if (newStatus === 'esign_pending') extraCompleted.push('video_verified', 'operations');
  if (newStatus === 'esign_completed') extraCompleted.push('esign');
  if (newStatus === 'payment_pending') extraCompleted.push('emandate');
  if (newStatus === 'disbursed') extraCompleted.push('disbursal', 'bank');

  await recordStageEvent({
    applicationId,
    stage: toStage,
    eventType: extraCompleted.includes(toStage) ? 'completed' : 'entered',
    fromStatus: previousStatus,
    toStatus: newStatus,
    ownerAdminId: resolveStageOwnerAdminId(app, toStage, adminId),
    actorAdminId: adminId,
    actorUserId: userId,
    metadata: payload.metadata,
  });

  for (const stage of extraCompleted) {
    if (stage === toStage) continue;
    await recordStageEvent({
      applicationId,
      stage,
      eventType: 'completed',
      fromStatus: previousStatus,
      toStatus: newStatus,
      ownerAdminId: resolveStageOwnerAdminId(app, stage, adminId),
      actorAdminId: adminId,
      actorUserId: userId,
      metadata: payload.metadata,
    });
  }
  return true;
}

async function recordAssignmentsBatch(rows = []) {
  const items = (rows || []).filter((r) => r.applicationId && r.stage && r.ownerAdminId);
  if (!items.length) return 0;
  const placeholders = items.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ');
  const params = [];
  for (const row of items) {
    const eventType = row.previousOwnerAdminId
      && Number(row.previousOwnerAdminId) !== Number(row.ownerAdminId)
      ? 'reassigned'
      : 'assigned';
    params.push(
      row.applicationId,
      row.stage,
      eventType,
      row.toStatus || null,
      row.ownerAdminId,
      row.previousOwnerAdminId || null,
      row.actorAdminId || null,
      actorType({ adminId: row.actorAdminId }),
      new Date()
    );
  }
  try {
    await db.query(
      `INSERT INTO ${STAGE_EVENTS}
         (application_id, stage, event_type, to_status, owner_admin_id,
          previous_owner_admin_id, actor_admin_id, actor_type, occurred_at)
       VALUES ${placeholders}`,
      params
    );
    return items.length;
  } catch (err) {
    console.error('[StageEvent] batch insert failed:', err.message);
    return 0;
  }
}

async function recordAssignment({
  applicationId,
  stage,
  ownerAdminId,
  previousOwnerAdminId = null,
  actorAdminId = null,
  toStatus = null,
}) {
  const eventType = previousOwnerAdminId && Number(previousOwnerAdminId) !== Number(ownerAdminId)
    ? 'reassigned'
    : 'assigned';
  return recordStageEvent({
    applicationId,
    stage,
    eventType,
    toStatus,
    ownerAdminId,
    previousOwnerAdminId,
    actorAdminId,
  });
}

function pendingReason(app) {
  if (app?.admin_remarks) return app.admin_remarks;
  return nextActionForStatus(app?.application_status);
}

async function getJourneyPipeline(applicationId) {
  const app = await db.query(
    `SELECT
       la.id, la.lead_id, la.loan_account_number, la.application_status, la.admin_remarks,
       la.assigned_to, la.assigned_at, la.credit_assigned_to, la.credit_assigned_at,
       la.underwriter_assigned_to, la.underwriter_assigned_at,
       la.ops_assigned_to, la.ops_assigned_at,
       la.created_at, la.submitted_at, la.disbursed_at,
       la.offer_sent_at, la.offer_accepted_at, la.video_verified_at, la.esign_completed_at,
       la.first_contact_at, la.application_started_at, la.application_completed_at, la.abandoned_at,
       tele.full_name AS telecaller_name,
       cm.full_name AS credit_manager_name,
       uw.full_name AS underwriter_name,
       ops.full_name AS ops_name
     FROM ${TABLES.LOAN_APPLICATIONS} la
     LEFT JOIN ${TABLES.ADMINS} tele ON tele.id = la.assigned_to
     LEFT JOIN ${TABLES.ADMINS} cm ON cm.id = la.credit_assigned_to
     LEFT JOIN ${TABLES.ADMINS} uw ON uw.id = la.underwriter_assigned_to
     LEFT JOIN ${TABLES.ADMINS} ops ON ops.id = la.ops_assigned_to
     WHERE la.id = ?`,
    [applicationId]
  );
  if (!app) throw Object.assign(new Error('Application not found'), { statusCode: 404 });

  // Latest Digio e-sign initiator (CM/ops who clicked Send to sign)
  const esignInit = await db.query(
    `SELECT ed.initiated_by_admin_id, ed.created_at, a.full_name AS initiator_name
     FROM ${TABLES.ESIGN_DOCUMENTS} ed
     LEFT JOIN ${TABLES.ADMINS} a ON a.id = ed.initiated_by_admin_id
     WHERE ed.loan_application_id = ?
     ORDER BY ed.id DESC
     LIMIT 1`,
    [applicationId]
  ).catch(() => null);

  if (esignInit) {
    app.esign_initiator_admin_id = esignInit.initiated_by_admin_id || null;
    app.esign_initiator_name = esignInit.initiator_name || null;
    app.esign_initiated_at = esignInit.created_at || null;
  }

  const events = await db.queryAll(
    `SELECT e.*, a.full_name AS owner_name, prev.full_name AS previous_owner_name, actor.full_name AS actor_name
     FROM ${STAGE_EVENTS} e
     LEFT JOIN ${TABLES.ADMINS} a ON a.id = e.owner_admin_id
     LEFT JOIN ${TABLES.ADMINS} prev ON prev.id = e.previous_owner_admin_id
     LEFT JOIN ${TABLES.ADMINS} actor ON actor.id = e.actor_admin_id
     WHERE e.application_id = ?
     ORDER BY e.occurred_at ASC, e.id ASC`,
    [applicationId]
  );

  const currentStage = stageForStatus(app.application_status, { assignedTo: app.assigned_to });
  const stages = buildJourneyStages(app, events || [], currentStage);
  const current = stages.find((s) => s.stage === currentStage) || null;
  const currentOwner = currentOwnerName(app, currentStage) || current?.owner_name || null;
  const previousOwner = current?.previous_owner_name || null;
  const created = app.created_at ? new Date(app.created_at).getTime() : Date.now();
  const end = app.disbursed_at ? new Date(app.disbursed_at).getTime() : Date.now();

  return {
    application_id: app.id,
    lead_id: app.lead_id,
    application_number: publicLoanRef(app),
    current_stage: currentStage,
    current_stage_label: STAGE_LABELS[currentStage] || currentStage,
    current_owner: currentOwner,
    previous_owner: previousOwner,
    status: app.application_status,
    pending_reason: pendingReason(app),
    next_action: nextActionForStatus(app.application_status),
    overall_tat_hours: Math.max(0, Math.round((end - created) / 36e5)),
    owners: {
      telecaller: { id: app.assigned_to, name: app.telecaller_name, assigned_at: app.assigned_at },
      credit_manager: { id: app.credit_assigned_to, name: app.credit_manager_name, assigned_at: app.credit_assigned_at },
      underwriter: { id: app.underwriter_assigned_to, name: app.underwriter_name, assigned_at: app.underwriter_assigned_at },
      operations: { id: app.ops_assigned_to, name: app.ops_name, assigned_at: app.ops_assigned_at },
    },
    timeline: {
      created_at: app.created_at,
      first_contact_at: app.first_contact_at,
      application_started_at: app.application_started_at,
      application_completed_at: app.application_completed_at,
      abandoned_at: app.abandoned_at,
      submitted_at: app.submitted_at,
      disbursed_at: app.disbursed_at,
    },
    stages,
    events: events || [],
  };
}

module.exports = {
  recordStageEvent,
  recordFromStatusChange,
  recordAssignment,
  recordAssignmentsBatch,
  closeStage,
  getJourneyPipeline,
  currentOwnerName,
  currentOwnerId,
  synthesizeJourneyStages,
  buildJourneyStages,
};
