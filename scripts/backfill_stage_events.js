/**
 * One-shot backfill of tbl_application_stage_events from existing loan timestamps.
 * Also fills missing application_completed_at from submitted_at.
 * Safe to re-run: skips applications that already have stage events.
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const db = require('../config/database');
const TABLES = require('../config/tables');
const { recordStageEvent } = require('../modules/loan/services/journey/stageEventService');
const { stageForStatus } = require('../modules/loan/services/journey/reportStageMap');

function hasOwner(id) {
  return Number(id || 0) > 0;
}

async function run() {
  const completedFill = await db.queryAll(
    `UPDATE ${TABLES.LOAN_APPLICATIONS}
     SET application_completed_at = submitted_at
     WHERE submitted_at IS NOT NULL AND application_completed_at IS NULL`
  );
  console.log(`[Backfill] application_completed_at filled: ${completedFill?.affectedRows || 0}`);

  const existing = await db.query(
    `SELECT COUNT(*) AS c FROM ${TABLES.APPLICATION_STAGE_EVENTS}`
  );
  console.log(`[Backfill] existing events: ${existing?.c || 0}`);

  const apps = await db.queryAll(
    `SELECT id, application_status, assigned_to, assigned_at, credit_assigned_to, credit_assigned_at,
            underwriter_assigned_to, underwriter_assigned_at, ops_assigned_to, ops_assigned_at,
            created_at, submitted_at, application_completed_at, offer_sent_at, offer_accepted_at,
            video_verified_at, esign_completed_at, disbursed_at
     FROM ${TABLES.LOAN_APPLICATIONS} la
     WHERE NOT EXISTS (
       SELECT 1 FROM ${TABLES.APPLICATION_STAGE_EVENTS} e WHERE e.application_id = la.id
     )
     ORDER BY la.id ASC
     LIMIT 5000`
  );

  let written = 0;
  for (const app of apps || []) {
    const teleAssigned = hasOwner(app.assigned_to);
    const intakeAt = app.application_completed_at || app.submitted_at;
    const points = [];

    if (app.created_at) {
      points.push({ stage: 'lead', at: app.created_at, owner: app.assigned_to, type: 'entered' });
    }
    if (intakeAt) {
      points.push({ stage: 'lead', at: intakeAt, owner: app.assigned_to, type: 'completed' });
    }

    if (teleAssigned && app.assigned_at) {
      points.push({ stage: 'telecaller', at: app.assigned_at, owner: app.assigned_to, type: 'assigned' });
      if (intakeAt) {
        points.push({ stage: 'telecaller', at: intakeAt, owner: app.assigned_to, type: 'completed' });
      }
    } else if (intakeAt) {
      points.push({
        stage: 'telecaller',
        at: intakeAt,
        owner: null,
        type: 'skipped',
        metadata: { reason: 'self-service' },
      });
    }

    if (intakeAt) {
      points.push({ stage: 'application', at: intakeAt, owner: app.assigned_to, type: 'completed' });
    }

    if (app.credit_assigned_at || hasOwner(app.credit_assigned_to) || app.submitted_at) {
      points.push({
        stage: 'credit_manager',
        at: app.credit_assigned_at || app.submitted_at,
        owner: app.credit_assigned_to,
        type: hasOwner(app.credit_assigned_to) ? 'assigned' : 'entered',
      });
    }

    points.push(
      { stage: 'underwriter', at: app.underwriter_assigned_at, owner: app.underwriter_assigned_to, type: 'assigned' },
      { stage: 'offer_sent', at: app.offer_sent_at, owner: app.underwriter_assigned_to, type: 'completed' },
      { stage: 'offer_accepted', at: app.offer_accepted_at, owner: app.underwriter_assigned_to, type: 'completed' },
      { stage: 'video_verified', at: app.video_verified_at, owner: app.ops_assigned_to, type: 'completed' },
      { stage: 'operations', at: app.ops_assigned_at, owner: app.ops_assigned_to, type: 'assigned' },
      { stage: 'esign', at: app.esign_completed_at, owner: app.ops_assigned_to, type: 'completed' },
      { stage: 'bank', at: app.disbursed_at, owner: app.ops_assigned_to, type: 'completed' },
    );

    const current = stageForStatus(app.application_status, { assignedTo: app.assigned_to });
    const hasCurrent = points.some((point) => point.stage === current && point.at);
    if (!hasCurrent) {
      points.push({
        stage: current,
        at: app.submitted_at || app.created_at,
        owner: app.credit_assigned_to || app.assigned_to,
        type: 'entered',
        metadata: { current: true },
      });
    }

    for (const point of points) {
      if (!point.at) continue;
      const ok = await recordStageEvent({
        applicationId: app.id,
        stage: point.stage,
        eventType: point.type,
        toStatus: app.application_status,
        ownerAdminId: point.owner,
        occurredAt: point.at,
        metadata: { backfill: true, ...(point.metadata || {}) },
      });
      if (ok) written += 1;
    }
  }

  const skippedMissing = await db.queryAll(
    `SELECT la.id, la.application_status, la.submitted_at, la.application_completed_at
     FROM ${TABLES.LOAN_APPLICATIONS} la
     WHERE (la.assigned_to IS NULL OR la.assigned_to = 0)
       AND la.submitted_at IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM ${TABLES.APPLICATION_STAGE_EVENTS} e
         WHERE e.application_id = la.id AND e.stage = 'telecaller'
       )
     ORDER BY la.id ASC
     LIMIT 5000`
  );
  for (const app of skippedMissing || []) {
    const ok = await recordStageEvent({
      applicationId: app.id,
      stage: 'telecaller',
      eventType: 'skipped',
      toStatus: app.application_status,
      occurredAt: app.application_completed_at || app.submitted_at,
      metadata: { backfill: true, reason: 'self-service' },
    });
    if (ok) written += 1;
  }
  console.log(`[Backfill] self-service skipped events: ${(skippedMissing || []).length}`);

  console.log(`[Backfill] apps=${(apps || []).length} events_written=${written}`);
  process.exit(0);
}

run().catch((err) => {
  console.error('[Backfill] failed:', err.message);
  process.exit(1);
});
