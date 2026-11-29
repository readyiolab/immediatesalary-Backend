const db = require('../../../../config/database');
const TABLES = require('../../../../config/tables');
const { APPLICATION_STATUS } = require('../../../../config/constants');
const { CREDIT_OPEN, CREDIT_POSITIVE_COMPLETED } = require('../../../loan/services/journey/reportStageMap');
const {
  activeStaffByRole,
  activeCreditManagersByBucket,
  assignOwner,
  leastLoadedDistribute,
  inList,
  recordAssignmentsBatch,
} = require('./allocationHelper');
const {
  bulkClassifyAndPersist,
  classifyAndPersistCreditBucket,
  BUCKET_CODES,
} = require('./creditBucketClassifier');
const { CREDIT_MANAGER_SHARED_STATUSES } = require('../../../../config/roleQueueStatuses');

const CREDIT_MANAGER_SHARED_STATUS_SET = new Set(CREDIT_MANAGER_SHARED_STATUSES);

/** Auto-assign pool and queue load. Drafts are never auto-assigned; Super Admin assigns them by hand. */
const CREDIT_OPEN_STATUSES = CREDIT_OPEN.concat(['recommended']);

let historyHasActorRole = true;

async function resolveActorRole(adminId) {
  const id = Number(adminId) || 0;
  if (!id) return 'system';
  const row = await db.query(
    `SELECT r.role_code
     FROM ${TABLES.ADMINS} a
     JOIN ${TABLES.ROLES} r ON r.id = a.role_id
     WHERE a.id = ?`,
    [id]
  );
  return row?.role_code || null;
}

async function writeAllocationHistoryRows(rows) {
  const items = (rows || []).filter((r) => r.loan_application_id && r.new_admin_id);
  if (!items.length) return;
  const withRole = historyHasActorRole;
  const cols = withRole ? 9 : 8;
  const rowPlaceholder = `(${Array(cols).fill('?').join(', ')})`;
  const placeholders = items.map(() => rowPlaceholder).join(', ');
  const params = [];
  const now = new Date();
  for (const row of items) {
    params.push(
      row.loan_application_id,
      row.lead_id || null,
      row.bucket_code,
      row.previous_admin_id || null,
      row.new_admin_id,
      row.assigned_by || null
    );
    if (withRole) params.push(row.actor_role || null);
    params.push(row.reason || null, now);
  }
  try {
    await db.query(
      `INSERT INTO ${TABLES.CREDIT_ALLOCATION_HISTORY}
         (loan_application_id, lead_id, bucket_code, previous_admin_id, new_admin_id, assigned_by,
          ${withRole ? 'actor_role, ' : ''}reason, created_at)
       VALUES ${placeholders}`,
      params
    );
  } catch (e) {
    // Migration 142 not applied yet: keep writing history without the role column.
    if (withRole && e.code === 'ER_BAD_FIELD_ERROR') {
      historyHasActorRole = false;
      return writeAllocationHistoryRows(rows);
    }
    throw e;
  }
}

async function activeCreditManagers() {
  return activeStaffByRole({
    roleCodes: 'credit_manager',
    ownerColumn: 'credit_assigned_to',
    openStatuses: CREDIT_OPEN_STATUSES,
  });
}

async function assignCreditManager(applicationId, adminId, assignedBy, options = {}) {
  const [app, actorRole] = await Promise.all([
    db.select(
      TABLES.LOAN_APPLICATIONS,
      'id, lead_id, credit_bucket, credit_assigned_to',
      'id = ?',
      [applicationId]
    ),
    resolveActorRole(assignedBy),
  ]);
  const result = await assignOwner({
    applicationId,
    adminId,
    assignedBy,
    ownerColumn: 'credit_assigned_to',
    ownerAtColumn: 'credit_assigned_at',
    actionType: 'ASSIGN_CREDIT_MANAGER',
    stage: 'credit_manager',
    roleLabel: 'Credit Manager',
  });
  await writeAllocationHistoryRows([{
    loan_application_id: applicationId,
    lead_id: app?.lead_id || null,
    bucket_code: app?.credit_bucket || options.bucketCode || 'fresh',
    previous_admin_id: result.previousOwnerId || null,
    new_admin_id: Number(adminId),
    assigned_by: assignedBy || null,
    actor_role: actorRole,
    reason: options.reason
      || (result.previousOwnerId ? 'Manual credit manager reassignment' : 'Manual credit manager assignment'),
  }]).catch((e) => console.error('[CreditAlloc] history:', e.message));
  return result;
}

/**
 * Final-submit hook: give this one application to the active Credit Manager with the
 * lightest open queue in its bucket. No-op if it already has an owner or is not open.
 */
async function assignCreditManagerOnSubmit(applicationId, assignedBy = 0) {
  const id = Number(applicationId);
  if (!id) return { success: false, assigned: false, message: 'Invalid application' };

  const app = await db.query(
    `SELECT la.id, la.lead_id, la.application_status, la.credit_assigned_to, la.credit_bucket, la.user_id,
            u.acquired_by_admin_id
     FROM ${TABLES.LOAN_APPLICATIONS} la
     LEFT JOIN ${TABLES.USERS} u ON u.id = la.user_id
     WHERE la.id = ?`,
    [id]
  );
  if (!app) return { success: false, assigned: false, message: 'Application not found' };
  const currentOwner = Number(app.credit_assigned_to || 0);
  if (currentOwner > 0) return { success: true, assigned: false, ownerId: currentOwner };
  if (!CREDIT_OPEN_STATUSES.includes(app.application_status)) {
    return { success: true, assigned: false, message: 'Application status not eligible for assignment' };
  }

  const bucket = app.credit_bucket || await classifyAndPersistCreditBucket(id);
  const [staff, actorRole] = await Promise.all([
    activeCreditManagersByBucket(bucket, CREDIT_OPEN_STATUSES),
    resolveActorRole(assignedBy),
  ]);
  if (!staff.length) {
    console.warn('[CreditAssign] No active credit managers for submit assignment');
    return { success: false, assigned: false, message: 'No active Credit Manager found' };
  }

  const acquiredId = Number(app.acquired_by_admin_id || 0);
  const acquiredInPool = acquiredId > 0
    ? staff.find((s) => Number(s.id) === acquiredId)
    : null;
  const pick = acquiredInPool ? acquiredId : Number(staff[0].id);
  const viaUtm = Boolean(acquiredInPool);
  const now = new Date();
  const res = await db.update(
    TABLES.LOAN_APPLICATIONS,
    { credit_assigned_to: pick, credit_assigned_at: now, updated_at: now },
    'id = ? AND (credit_assigned_to IS NULL OR credit_assigned_to = 0)',
    [id]
  );
  if (!res?.affected_rows) return { success: true, assigned: false, message: 'Already assigned' };

  await writeAllocationHistoryRows([{
    loan_application_id: id,
    lead_id: app.lead_id || null,
    bucket_code: bucket,
    previous_admin_id: null,
    new_admin_id: pick,
    assigned_by: assignedBy || null,
    actor_role: actorRole,
    reason: viaUtm
      ? 'Auto-assigned to acquiring CM (UTM) on submit'
      : `Auto-assigned to ${bucket} bucket on submit`,
  }]).catch((e) => console.error('[CreditAssign] submit history:', e.message));
  await recordAssignmentsBatch([{
    applicationId: id,
    stage: 'credit_manager',
    ownerAdminId: pick,
    actorAdminId: assignedBy || null,
    toStatus: app.application_status,
  }]).catch((e) => console.error('[CreditAssign] submit stage event:', e.message));

  return { success: true, assigned: true, ownerId: pick, bucket };
}

/** Catch-up for any submitted case left without a Credit Manager. */
async function autoAssignCreditManagers(assignedBy = 0) {
  const applications = await db.queryAll(
    `SELECT id, lead_id, credit_bucket, application_status
     FROM ${TABLES.LOAN_APPLICATIONS}
     WHERE (credit_assigned_to IS NULL OR credit_assigned_to = 0)
       AND application_status IN (${inList(CREDIT_OPEN_STATUSES)})
     ORDER BY COALESCE(submitted_at, created_at) ASC, id ASC
     LIMIT 500`,
    CREDIT_OPEN_STATUSES
  );

  if (!applications.length) {
    return { success: true, totalAssigned: 0, distribution: {} };
  }

  const needsClassify = applications.filter((a) => !a.credit_bucket).map((a) => a.id);
  const classified = needsClassify.length ? await bulkClassifyAndPersist(needsClassify) : {};
  const appById = new Map();
  const byBucket = {};
  for (const app of applications) {
    appById.set(app.id, app);
    const bucket = app.credit_bucket || classified[app.id] || 'fresh';
    if (!byBucket[bucket]) byBucket[bucket] = [];
    byBucket[bucket].push(app.id);
  }

  const actorRole = await resolveActorRole(assignedBy);
  let totalAssigned = 0;
  const distribution = {};
  const historyRows = [];
  const stageRows = [];

  for (const bucket of BUCKET_CODES) {
    const appIds = byBucket[bucket] || [];
    if (!appIds.length) continue;

    const staff = await activeCreditManagersByBucket(bucket, CREDIT_OPEN_STATUSES);
    if (!staff.length) {
      console.warn(`[CreditAssign] No active credit managers for bucket: ${bucket}`);
      continue;
    }

    const assignments = leastLoadedDistribute(appIds, staff);
    for (const [staffId, ids] of Object.entries(assignments)) {
      if (!ids.length) continue;
      await db.query(
        `UPDATE ${TABLES.LOAN_APPLICATIONS}
         SET credit_assigned_to = ?, credit_assigned_at = NOW(), updated_at = NOW()
         WHERE id IN (${inList(ids)})
           AND (credit_assigned_to IS NULL OR credit_assigned_to = 0)`,
        [Number(staffId), ...ids]
      );
      distribution[staffId] = (distribution[staffId] || 0) + ids.length;
      totalAssigned += ids.length;

      for (const id of ids) {
        const app = appById.get(id);
        historyRows.push({
          loan_application_id: id,
          lead_id: app?.lead_id || null,
          bucket_code: bucket,
          previous_admin_id: null,
          new_admin_id: Number(staffId),
          assigned_by: assignedBy || null,
          actor_role: actorRole,
          reason: `Auto-assigned to ${bucket} bucket`,
        });
        stageRows.push({
          applicationId: id,
          stage: 'credit_manager',
          ownerAdminId: Number(staffId),
          actorAdminId: assignedBy || null,
          toStatus: app?.application_status,
        });
      }
    }
  }

  if (historyRows.length) {
    await writeAllocationHistoryRows(historyRows).catch((e) =>
      console.error('[CreditAssign] bulk history failed:', e.message)
    );
  }
  if (stageRows.length) {
    await recordAssignmentsBatch(stageRows).catch((e) =>
      console.error('[CreditAssign] batch stage events failed:', e.message)
    );
  }

  return { success: true, totalAssigned, distribution };
}

async function listUnassignedCreditLeads(filters = {}) {
  return listUnassigned({
    ownerColumn: 'credit_assigned_to',
    openStatuses: CREDIT_OPEN_STATUSES,
    filters,
    extraSelect: ', la.credit_bucket',
  });
}

async function assignCreditManagersBatch(applicationIds, adminId, assignedBy) {
  const ids = (applicationIds || []).map(Number).filter(Boolean);
  if (!ids.length) {
    return { success: true, total: 0, results: [] };
  }
  const targetId = Number(adminId);

  const [apps, actorRole] = await Promise.all([
    db.queryAll(
      `SELECT id, lead_id, credit_bucket, credit_assigned_to, application_status
       FROM ${TABLES.LOAN_APPLICATIONS}
       WHERE id IN (${inList(ids)})`,
      ids
    ),
    resolveActorRole(assignedBy),
  ]);

  const changed = (apps || []).filter((app) => Number(app.credit_assigned_to || 0) !== targetId);
  if (!changed.length) {
    return { success: true, total: ids.length, assigned: 0 };
  }

  const changedIds = changed.map((a) => a.id);
  const needsClassify = changed.filter((a) => !a.credit_bucket).map((a) => a.id);
  const classified = needsClassify.length ? await bulkClassifyAndPersist(needsClassify) : {};

  await db.query(
    `UPDATE ${TABLES.LOAN_APPLICATIONS}
     SET credit_assigned_to = ?, credit_assigned_at = NOW(), updated_at = NOW()
     WHERE id IN (${inList(changedIds)})`,
    [targetId, ...changedIds]
  );

  const historyRows = [];
  const stageRows = [];
  const transfers = [];

  for (const app of changed) {
    const previous = Number(app.credit_assigned_to || 0) || null;
    historyRows.push({
      loan_application_id: app.id,
      lead_id: app.lead_id || null,
      bucket_code: app.credit_bucket || classified[app.id] || 'fresh',
      previous_admin_id: previous,
      new_admin_id: targetId,
      assigned_by: assignedBy || null,
      actor_role: actorRole,
      reason: previous ? 'Manual credit manager reassignment' : 'Batch credit manager assignment',
    });
    stageRows.push({
      applicationId: app.id,
      stage: 'credit_manager',
      ownerAdminId: targetId,
      previousOwnerAdminId: previous,
      actorAdminId: assignedBy || null,
      toStatus: app.application_status,
    });
    if (previous) transfers.push({ id: app.id, previous });
  }

  if (historyRows.length) {
    await writeAllocationHistoryRows(historyRows).catch((e) =>
      console.error('[CreditAlloc] batch history failed:', e.message)
    );
  }
  if (stageRows.length) {
    await recordAssignmentsBatch(stageRows).catch(() => {});
  }
  if (transfers.length) {
    const workflowReviewService = require('../workflow/workflowReviewService');
    for (const t of transfers) {
      await workflowReviewService.reassignCreditManager(t.id, targetId, assignedBy || targetId, {
        previousOwnerId: t.previous,
        skipUpdate: true,
        actorRole,
      }).catch(() => {});
    }
  }

  return { success: true, total: ids.length, assigned: historyRows.length };
}

/**
 * Moves open cases held by a Credit Manager who is no longer active (or no longer a CM)
 * or who has that bucket disabled, to the active CM with the lightest queue in that bucket.
 */
async function reassignIneligibleCreditCases(assignedBy = null) {
  const managers = await db.queryAll(
    `SELECT a.id, a.full_name,
            COALESCE(cb.bucket_fresh, 1) AS bucket_fresh,
            COALESCE(cb.bucket_repeat, 1) AS bucket_repeat,
            COALESCE(cb.bucket_sanctional, 0) AS bucket_sanctional
     FROM ${TABLES.ADMINS} a
     JOIN ${TABLES.ROLES} r ON r.id = a.role_id
     LEFT JOIN ${TABLES.CREDIT_MANAGER_BUCKETS} cb ON cb.admin_id = a.id
     WHERE r.role_code = 'credit_manager' AND a.status = 'active'`
  );

  const managerMap = new Map();
  for (const m of managers || []) {
    managerMap.set(Number(m.id), {
      id: Number(m.id),
      full_name: m.full_name,
      fresh: Number(m.bucket_fresh) === 1,
      repeat: Number(m.bucket_repeat) === 1,
      sanctional: Number(m.bucket_sanctional) === 1,
    });
  }

  const openApps = await db.queryAll(
    `SELECT la.id, la.lead_id, la.credit_bucket, la.credit_assigned_to, la.application_status
     FROM ${TABLES.LOAN_APPLICATIONS} la
     WHERE la.credit_assigned_to IS NOT NULL AND la.credit_assigned_to > 0
       AND la.application_status IN (${inList(CREDIT_OPEN_STATUSES)})
     ORDER BY COALESCE(la.submitted_at, la.created_at) ASC, la.id ASC`,
    CREDIT_OPEN_STATUSES
  );

  if (!openApps.length) {
    return { success: true, reassignedCount: 0, reassignments: [] };
  }

  const needsClassify = openApps.filter((a) => !a.credit_bucket).map((a) => a.id);
  const classified = needsClassify.length ? await bulkClassifyAndPersist(needsClassify) : {};
  const appById = new Map();
  const byBucket = {};
  const ineligible = [];

  for (const app of openApps) {
    const bucket = app.credit_bucket || classified[app.id] || 'fresh';
    const currentOwnerId = Number(app.credit_assigned_to);
    const owner = managerMap.get(currentOwnerId);
    const status = String(app.application_status || '').toLowerCase();
    const isReturnedCase = status === APPLICATION_STATUS.RETURNED_TO_CREDIT_MANAGER;
    // An active CM who prepared a case returned by underwriter remains eligible to handle it
    const isEligible = owner && (isReturnedCase || owner[bucket] === true);

    if (!isEligible) {
      appById.set(app.id, app);
      if (!byBucket[bucket]) byBucket[bucket] = [];
      byBucket[bucket].push(app.id);
      ineligible.push({
        id: app.id,
        isInactive: !owner,
      });
    }
  }

  if (!ineligible.length) {
    return { success: true, reassignedCount: 0, reassignments: [] };
  }

  const inactiveSet = new Set(ineligible.filter((i) => i.isInactive).map((i) => i.id));
  const actorRole = await resolveActorRole(assignedBy);
  let totalReassigned = 0;
  const historyRows = [];
  const stageRows = [];
  const reassignments = [];

  for (const bucket of BUCKET_CODES) {
    const appIds = byBucket[bucket] || [];
    if (!appIds.length) continue;

    const staff = await activeCreditManagersByBucket(bucket, CREDIT_OPEN_STATUSES);
    if (!staff.length) {
      console.warn(`[CreditReassign] No active credit managers for bucket: ${bucket}`);
      continue;
    }
    const nameById = new Map(staff.map((s) => [Number(s.id), s.full_name]));

    const assignments = leastLoadedDistribute(appIds, staff);
    for (const [staffId, ids] of Object.entries(assignments)) {
      if (!ids.length) continue;
      const newId = Number(staffId);
      await db.query(
        `UPDATE ${TABLES.LOAN_APPLICATIONS}
         SET credit_assigned_to = ?, credit_assigned_at = NOW(), updated_at = NOW()
         WHERE id IN (${inList(ids)})`,
        [newId, ...ids]
      );
      totalReassigned += ids.length;

      for (const id of ids) {
        const app = appById.get(id);
        const prevId = Number(app.credit_assigned_to);
        const reason = inactiveSet.has(id)
          ? 'Reassigned from inactive credit manager'
          : `Reassigned from disabled ${bucket} bucket`;
        historyRows.push({
          loan_application_id: id,
          lead_id: app?.lead_id || null,
          bucket_code: bucket,
          previous_admin_id: prevId,
          new_admin_id: newId,
          assigned_by: assignedBy || null,
          actor_role: actorRole,
          reason,
        });
        stageRows.push({
          applicationId: id,
          stage: 'credit_manager',
          ownerAdminId: newId,
          previousOwnerAdminId: prevId,
          actorAdminId: assignedBy || null,
          toStatus: app.application_status,
        });
        reassignments.push({
          applicationId: id,
          leadId: app.lead_id,
          bucket,
          from: prevId,
          to: newId,
          toName: nameById.get(newId) || `Admin #${newId}`,
        });
      }
    }
  }

  if (historyRows.length) {
    await writeAllocationHistoryRows(historyRows).catch((e) =>
      console.error('[CreditReassign] history failed:', e.message)
    );
  }
  if (stageRows.length) {
    await recordAssignmentsBatch(stageRows).catch((e) =>
      console.error('[CreditReassign] stage events failed:', e.message)
    );
  }
  if (reassignments.length) {
    const workflowReviewService = require('../workflow/workflowReviewService');
    for (const r of reassignments) {
      await workflowReviewService.reassignCreditManager(r.applicationId, r.to, assignedBy || r.to, {
        previousOwnerId: r.from,
        skipUpdate: true,
        actorRole,
      }).catch(() => {});
    }
  }

  return {
    success: true,
    reassignedCount: totalReassigned,
    reassignments,
  };
}

async function assertCreditManagerAccess(applicationId, staff, preloaded = null, options = {}) {
  const role = String(staff?.role_code || staff?.role || '').toLowerCase();
  if (role !== 'credit_manager') return true;

  let assignedTo = preloaded?.credit_assigned_to;
  let appStatus = preloaded?.application_status;
  if (assignedTo === undefined || appStatus === undefined) {
    const app = await db.select(
      TABLES.LOAN_APPLICATIONS,
      'id, credit_assigned_to, application_status',
      'id = ?',
      [applicationId]
    );
    if (!app) throw new Error('Application not found');
    if (assignedTo === undefined) assignedTo = app.credit_assigned_to;
    if (appStatus === undefined) appStatus = app.application_status;
  }

  // All CMs may work drafts (intake is telecaller-owned).
  // Closed / rejected / disbursed are view-only for non-assigned CMs (team shared).
  const status = String(appStatus || '').toLowerCase();
  if (status === 'draft') return true;
  if (options.readOnly === true && CREDIT_MANAGER_SHARED_STATUS_SET.has(status)) return true;

  if (Number(assignedTo) !== Number(staff.id)) {
    const err = new Error('This lead is not assigned to you');
    err.statusCode = 403;
    throw err;
  }
  return true;
}

const { listUnassigned } = require('./allocationHelper');

module.exports = {
  CREDIT_OPEN_STATUSES,
  CREDIT_POSITIVE_COMPLETED,
  activeCreditManagers,
  assignCreditManager,
  assignCreditManagerOnSubmit,
  autoAssignCreditManagers,
  listUnassignedCreditLeads,
  assignCreditManagersBatch,
  reassignIneligibleCreditCases,
  assertCreditManagerAccess,
  writeAllocationHistoryRows,
  resolveActorRole,
};
