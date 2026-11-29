/**
 * Pure journey timeline helpers — no database access.
 */
const {
  STAGES,
  STAGE_LABELS,
  ownerColumnForStage,
} = require('./reportStageMap');

function currentOwnerName(app, stage) {
  const col = ownerColumnForStage(stage);
  if (col === 'assigned_to') return app.telecaller_name || null;
  if (col === 'credit_assigned_to') return app.credit_manager_name || null;
  if (col === 'underwriter_assigned_to') return app.underwriter_name || null;
  if (col === 'ops_assigned_to') {
    return (
      app.ops_name ||
      (['esign'].includes(stage) ? app.esign_initiator_name : null) ||
      (['video_verified', 'operations', 'esign', 'emandate'].includes(stage)
        ? app.esign_initiator_name || app.credit_manager_name
        : null) ||
      null
    );
  }
  return null;
}

function currentOwnerId(app, stage) {
  const col = ownerColumnForStage(stage);
  return app ? Number(app[col] || 0) || null : null;
}

function hasTelecaller(app) {
  return Number(app?.assigned_to || 0) > 0;
}

function synthesizeJourneyStages(app, currentStage) {
  const currentIdx = STAGES.indexOf(currentStage);
  const intakeDone = Boolean(app.submitted_at || app.application_completed_at);
  const teleAssigned = hasTelecaller(app);
  const opsId = app.ops_assigned_to || null;
  const opsName = app.ops_name || null;
  const cmId = app.credit_assigned_to || null;
  const cmName = app.credit_manager_name || null;
  const esignInitiatorId = app.esign_initiator_admin_id || null;
  const esignInitiatorName = app.esign_initiator_name || null;
  /** Ops first, then who actually ran Digio / CM owning the case. */
  const postOfferOwnerId = opsId || esignInitiatorId || cmId || null;
  const postOfferOwnerName = opsName || esignInitiatorName || cmName || null;
  const esignOwnerId = esignInitiatorId || opsId || cmId || null;
  const esignOwnerName = esignInitiatorName || opsName || cmName || null;

  const fallbacks = {
    lead: {
      entered_at: app.created_at || null,
      completed_at: app.submitted_at || app.application_completed_at || null,
      owner_admin_id: teleAssigned ? app.assigned_to : null,
      owner_name: teleAssigned ? app.telecaller_name : null,
    },
    telecaller: {
      entered_at: teleAssigned ? (app.assigned_at || app.created_at) : (intakeDone ? app.created_at : null),
      completed_at: intakeDone ? (app.application_completed_at || app.submitted_at) : null,
      owner_admin_id: teleAssigned ? app.assigned_to : null,
      owner_name: teleAssigned ? app.telecaller_name : (intakeDone ? 'Self-service' : null),
      skipped: !teleAssigned && intakeDone,
    },
    application: {
      entered_at: app.application_started_at || app.submitted_at || null,
      completed_at: app.application_completed_at || app.submitted_at || null,
      owner_admin_id: teleAssigned ? app.assigned_to : null,
      owner_name: teleAssigned ? app.telecaller_name : (intakeDone ? 'Self-service' : null),
    },
    credit_manager: {
      entered_at: app.credit_assigned_at || app.submitted_at || null,
      completed_at: app.offer_sent_at || app.underwriter_assigned_at || null,
      owner_admin_id: cmId,
      owner_name: cmName,
    },
    verification: {
      entered_at: app.credit_assigned_at || app.submitted_at || null,
      completed_at: app.underwriter_assigned_at || app.offer_sent_at || null,
      owner_admin_id: cmId,
      owner_name: cmName,
    },
    underwriter: {
      entered_at: app.underwriter_assigned_at || app.offer_sent_at || null,
      completed_at: app.offer_sent_at || null,
      owner_admin_id: app.underwriter_assigned_to || null,
      owner_name: app.underwriter_name || null,
    },
    offer_sent: {
      entered_at: app.offer_sent_at || null,
      completed_at: app.offer_accepted_at || null,
      owner_admin_id: app.underwriter_assigned_to || null,
      owner_name: app.underwriter_name || null,
    },
    offer_accepted: {
      entered_at: app.offer_accepted_at || null,
      completed_at: app.video_verified_at || app.ops_assigned_at || null,
      owner_admin_id: app.underwriter_assigned_to || null,
      owner_name: app.underwriter_name || null,
    },
    video_declaration: {
      entered_at: app.offer_accepted_at || null,
      completed_at: app.video_verified_at || null,
      owner_admin_id: opsId || app.underwriter_assigned_to || cmId || null,
      owner_name: opsName || app.underwriter_name || cmName || null,
    },
    video_verified: {
      entered_at: app.video_verified_at || null,
      completed_at: app.video_verified_at || null,
      owner_admin_id: postOfferOwnerId,
      owner_name: postOfferOwnerName,
    },
    operations: {
      entered_at: app.ops_assigned_at || app.video_verified_at || app.esign_initiated_at || null,
      completed_at: app.esign_completed_at || app.disbursed_at || null,
      owner_admin_id: postOfferOwnerId,
      owner_name: postOfferOwnerName,
    },
    esign: {
      entered_at: app.esign_initiated_at || app.esign_completed_at || null,
      completed_at: app.esign_completed_at || null,
      owner_admin_id: esignOwnerId,
      owner_name: esignOwnerName,
    },
    emandate: {
      entered_at: app.esign_completed_at || null,
      completed_at: app.disbursed_at || null,
      owner_admin_id: postOfferOwnerId,
      owner_name: postOfferOwnerName,
    },
    disbursal: {
      entered_at: app.disbursed_at || null,
      completed_at: app.disbursed_at || null,
      owner_admin_id: opsId || null,
      owner_name: opsName || null,
    },
    bank: {
      entered_at: app.disbursed_at || null,
      completed_at: app.disbursed_at || null,
      owner_admin_id: opsId || null,
      owner_name: opsName || null,
    },
  };

  const isDisbursedTerminal = ['disbursed', 'closed', 'settled'].includes(String(app.application_status || '').toLowerCase());

  return STAGES.map((stage, idx) => {
    const fb = fallbacks[stage] || {};
    const isCurrent = stage === currentStage;
    const beforeCurrent = currentIdx >= 0 && idx < currentIdx;
    let status = 'not_started';
    if (fb.skipped) status = 'skipped';
    else if (isCurrent && isDisbursedTerminal && stage === 'bank') status = 'completed';
    else if (isCurrent) status = 'current';
    else if (beforeCurrent) status = 'completed';
    return {
      stage,
      label: STAGE_LABELS[stage] || stage,
      status,
      entered_at: fb.entered_at || null,
      completed_at: status === 'current' ? null : (fb.completed_at || (beforeCurrent ? fb.entered_at : null) || null),
      duration_seconds: null,
      owner_admin_id: fb.owner_admin_id || null,
      owner_name: fb.owner_name || null,
      previous_owner_name: null,
      events: [],
    };
  });
}

function stagesFromEvents(events, currentStage, app = {}) {
  const isDisbursedTerminal = ['disbursed', 'closed', 'settled'].includes(String(app?.application_status || '').toLowerCase());

  return STAGES.map((stage) => {
    const stageEvents = (events || []).filter((e) => e.stage === stage);
    const entered = stageEvents.find((e) => ['entered', 'assigned', 'reassigned', 'skipped'].includes(e.event_type))
      || stageEvents[0];
    const closed = [...stageEvents].reverse().find((e) =>
      ['exited', 'completed', 'rejected', 'skipped'].includes(e.event_type)
    );
    const last = stageEvents[stageEvents.length - 1];
    const isCurrent = stage === currentStage;
    const skipped = stageEvents.some((e) => e.event_type === 'skipped');
    let status = 'not_started';
    if (skipped && !isCurrent) status = 'skipped';
    else if (isCurrent && isDisbursedTerminal && stage === 'bank') status = 'completed';
    else if (isCurrent) status = 'current';
    else if (closed) status = closed.event_type;
    else if (entered) status = 'entered';
    return {
      stage,
      label: STAGE_LABELS[stage] || stage,
      status,
      entered_at: entered?.occurred_at || null,
      completed_at: status === 'current' ? null : (closed?.occurred_at || (isDisbursedTerminal && stage === 'bank' ? app?.disbursed_at : null) || null),
      duration_seconds: closed?.duration_seconds || null,
      owner_admin_id: last?.owner_admin_id || last?.actor_admin_id || null,
      owner_name: last?.owner_name || last?.actor_name || null,
      previous_owner_name: last?.previous_owner_name || null,
      events: stageEvents,
    };
  });
}

function buildJourneyStages(app, events, currentStage) {
  const synthesized = synthesizeJourneyStages(app, currentStage);
  if (!events || events.length === 0) return synthesized;
  const fromEvents = stagesFromEvents(events, currentStage, app);
  return fromEvents.map((stage, idx) => {
    const fb = synthesized[idx] || {};
    const status = stage.status === 'not_started' && fb.status && fb.status !== 'not_started'
      ? fb.status
      : stage.status;
    const started = status !== 'not_started';
    return {
      ...stage,
      status,
      entered_at: started ? (stage.entered_at || fb.entered_at || null) : null,
      completed_at: status === 'current' ? null : (stage.completed_at || fb.completed_at || null),
      owner_admin_id: started ? (stage.owner_admin_id || fb.owner_admin_id || null) : null,
      owner_name: started ? (stage.owner_name || fb.owner_name || null) : null,
    };
  });
}

module.exports = {
  currentOwnerName,
  currentOwnerId,
  synthesizeJourneyStages,
  stagesFromEvents,
  buildJourneyStages,
};
