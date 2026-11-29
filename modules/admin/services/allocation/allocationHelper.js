const db = require('../../../../config/database');
const TABLES = require('../../../../config/tables');
const { logAdminActivity } = require('../shared/shared');
const { recordAssignment } = require('../../../loan/services/journey/stageEventService');

function inList(values) {
  return values.map(() => '?').join(',');
}

function balancedDistribute(ids, assignees) {
  const assignments = {};
  (assignees || []).forEach((a) => {
    assignments[a.id] = [];
  });
  if (!ids?.length || !assignees?.length) return assignments;
  const per = Math.floor(ids.length / assignees.length);
  let index = 0;
  for (const person of assignees) {
    for (let i = 0; i < per && index < ids.length; i += 1) {
      assignments[person.id].push(ids[index]);
      index += 1;
    }
  }
  while (index < ids.length) {
    const person = assignees[index % assignees.length];
    assignments[person.id].push(ids[index]);
    index += 1;
  }
  return assignments;
}

/**
 * Greedy split: each id goes to whoever currently has the lowest load, so a batch
 * tops up the lighter queue first. Assignees must carry `current_load`.
 */
function leastLoadedDistribute(ids, assignees) {
  const assignments = {};
  const pool = (assignees || []).map((a) => ({ id: a.id, load: Number(a.current_load) || 0 }));
  pool.forEach((p) => {
    assignments[p.id] = [];
  });
  if (!ids?.length || !pool.length) return assignments;
  for (const id of ids) {
    let pick = pool[0];
    for (const p of pool) {
      if (p.load < pick.load || (p.load === pick.load && Number(p.id) < Number(pick.id))) pick = p;
    }
    assignments[pick.id].push(id);
    pick.load += 1;
  }
  return assignments;
}

async function activeCreditManagersByBucket(bucketCode, openStatuses) {
  const { BUCKET_COLUMN } = require('./creditBucketClassifier');
  const col = BUCKET_COLUMN[bucketCode];
  if (!col) return [];
  const defaultVal = bucketCode === 'sanctional' ? 0 : 1;
  // Respect bucket toggles; load is per bucket so fresh is not skewed by repeat/sanctional backlog.
  return db.queryAll(
    `SELECT a.id, a.full_name, COALESCE(l.cnt, 0) AS current_load
     FROM ${TABLES.ADMINS} a
     JOIN ${TABLES.ROLES} r ON a.role_id = r.id
     LEFT JOIN ${TABLES.CREDIT_MANAGER_BUCKETS} cb ON cb.admin_id = a.id
     LEFT JOIN (
       SELECT la.credit_assigned_to AS admin_id, COUNT(*) AS cnt
       FROM ${TABLES.LOAN_APPLICATIONS} la
       WHERE la.credit_assigned_to > 0
         AND COALESCE(la.credit_bucket, 'fresh') = ?
         AND la.application_status IN (${inList(openStatuses)})
       GROUP BY la.credit_assigned_to
     ) l ON l.admin_id = a.id
     WHERE r.role_code = 'credit_manager' AND a.status = 'active'
       AND COALESCE(cb.${col}, ${defaultVal}) = 1
     ORDER BY current_load ASC, a.id ASC`,
    [bucketCode, ...openStatuses]
  );
}

async function recordAssignmentsBatch(rows) {
  const { recordAssignmentsBatch: batchInsert } = require('../../../loan/services/journey/stageEventService');
  return batchInsert(rows);
}

async function activeStaffByRole({ roleCodes, ownerColumn, openStatuses }) {
  const codes = Array.isArray(roleCodes) ? roleCodes : [roleCodes];
  return db.queryAll(
    `SELECT a.id, a.full_name,
            (SELECT COUNT(*) FROM ${TABLES.LOAN_APPLICATIONS} la
             WHERE la.${ownerColumn} = a.id
               AND la.application_status IN (${inList(openStatuses)})
            ) AS current_load
     FROM ${TABLES.ADMINS} a
     JOIN ${TABLES.ROLES} r ON a.role_id = r.id
     WHERE r.role_code IN (${inList(codes)}) AND a.status = 'active'
     ORDER BY current_load ASC, a.id ASC`,
    [...openStatuses, ...codes]
  );
}

function duplicateAssignError(roleLabel) {
  const err = new Error(`Lead is already assigned to this ${roleLabel}`);
  err.statusCode = 400;
  return err;
}

async function assignOwner({
  applicationId,
  adminId,
  assignedBy,
  ownerColumn,
  ownerAtColumn,
  actionType,
  stage,
  roleLabel,
}) {
  const application = await db.select(
    TABLES.LOAN_APPLICATIONS,
    `id, application_status, ${ownerColumn}`,
    'id = ?',
    [applicationId]
  );
  if (!application) throw new Error('Application not found');

  const previous = Number(application[ownerColumn] || 0) || null;
  if (previous && Number(previous) === Number(adminId)) {
    throw duplicateAssignError(roleLabel);
  }

  await db.update(
    TABLES.LOAN_APPLICATIONS,
    {
      [ownerColumn]: adminId,
      [ownerAtColumn]: new Date(),
      updated_at: new Date(),
    },
    'id = ?',
    [applicationId]
  );

  await recordAssignment({
    applicationId,
    stage,
    ownerAdminId: adminId,
    previousOwnerAdminId: previous,
    actorAdminId: assignedBy || null,
    toStatus: application.application_status,
  }).catch((e) => console.error('[StageEvent] assign:', e.message));

  if (assignedBy) {
    await logAdminActivity(
      assignedBy,
      actionType,
      TABLES.LOAN_APPLICATIONS,
      applicationId,
      null,
      { [ownerColumn]: previous },
      { [ownerColumn]: adminId }
    );
  }

  if (previous && Number(previous) !== Number(adminId)) {
    const workflowReviewService = require('../workflow/workflowReviewService');
    if (ownerColumn === 'credit_assigned_to') {
      await workflowReviewService.reassignCreditManager(applicationId, Number(adminId), assignedBy || Number(adminId), {
        previousOwnerId: previous,
        skipUpdate: true,
      }).catch(() => {});
    } else if (ownerColumn === 'underwriter_assigned_to') {
      await workflowReviewService.reassignUnderwriter(applicationId, Number(adminId), assignedBy || Number(adminId), {
        previousOwnerId: previous,
        skipUpdate: true,
      }).catch(() => {});
    }
  }
  return { success: true, previousOwnerId: previous, ownerId: Number(adminId) };
}

/** Cap catch-up batch so list-triggered auto-assign cannot scan/update unbounded open backlog. */
const AUTO_ASSIGN_BATCH_LIMIT = 500;

async function autoAssignOwners({
  assignedBy = 0,
  roleCodes,
  ownerColumn,
  ownerAtColumn,
  openStatuses,
  actionType,
  stage,
  roleLabel,
  limit = AUTO_ASSIGN_BATCH_LIMIT,
}) {
  const staff = await activeStaffByRole({ roleCodes, ownerColumn, openStatuses });
  if (!staff.length) {
    return { success: false, message: `No active ${roleLabel} found for assignment`, totalAssigned: 0 };
  }

  const batchLimit = Math.min(Math.max(Number(limit) || AUTO_ASSIGN_BATCH_LIMIT, 1), 500);
  const applications = await db.queryAll(
    `SELECT id FROM ${TABLES.LOAN_APPLICATIONS}
     WHERE (${ownerColumn} IS NULL OR ${ownerColumn} = 0)
       AND application_status IN (${inList(openStatuses)})
     ORDER BY COALESCE(submitted_at, created_at) ASC, id ASC
     LIMIT ${batchLimit}`,
    openStatuses
  );

  if (!applications.length) {
    return { success: true, totalAssigned: 0, distribution: {} };
  }

  const appIds = applications.map((a) => a.id);
  const assignments = balancedDistribute(appIds, staff);
  const distribution = {};

  for (const [staffId, ids] of Object.entries(assignments)) {
    if (!ids.length) continue;
    await db.query(
      `UPDATE ${TABLES.LOAN_APPLICATIONS}
       SET ${ownerColumn} = ?, ${ownerAtColumn} = NOW(), updated_at = NOW()
       WHERE id IN (${inList(ids)})`,
      [Number(staffId), ...ids]
    );
    distribution[staffId] = ids.length;
    for (const id of ids) {
      await recordAssignment({
        applicationId: id,
        stage,
        ownerAdminId: Number(staffId),
        actorAdminId: assignedBy || null,
      }).catch((e) => console.error('[StageEvent] auto-assign:', e.message));
    }
  }

  return { success: true, totalAssigned: appIds.length, distribution };
}

async function assignNextOwnerIfUnassigned({
  applicationId,
  assignedBy = 0,
  roleCodes,
  ownerColumn,
  ownerAtColumn,
  openStatuses,
  actionType,
  stage,
  roleLabel,
}) {
  const application = await db.select(
    TABLES.LOAN_APPLICATIONS,
    `id, application_status, ${ownerColumn}`,
    'id = ?',
    [applicationId]
  );
  if (!application) {
    return { success: false, assigned: false, message: 'Application not found' };
  }

  const currentOwner = Number(application[ownerColumn] || 0);
  if (currentOwner > 0) {
    return { success: true, assigned: false, ownerId: currentOwner, message: 'Already assigned' };
  }

  if (!openStatuses.includes(application.application_status)) {
    return {
      success: true,
      assigned: false,
      message: 'Application status not eligible for assignment',
    };
  }

  const staff = await activeStaffByRole({ roleCodes, ownerColumn, openStatuses });
  if (!staff.length) {
    return {
      success: false,
      assigned: false,
      message: `No active ${roleLabel} found for assignment`,
    };
  }

  const pick = staff[0];
  const result = await assignOwner({
    applicationId,
    adminId: pick.id,
    assignedBy,
    ownerColumn,
    ownerAtColumn,
    actionType,
    stage,
    roleLabel,
  });

  return {
    success: true,
    assigned: true,
    ownerId: result.ownerId,
    distribution: { [pick.id]: 1 },
  };
}

const LEAD_SORTS = {
  queue_at: 'la.queue_at',
  lead_id: 'la.lead_id',
};

function reportPage(filters = {}, maxPageSize = 50) {
  const page = Math.max(1, parseInt(filters.page, 10) || 1);
  let pageSize = parseInt(filters.pageSize || filters.page_size, 10);
  const cap = Math.min(Math.max(Number(maxPageSize) || 50, 1), 500);
  if (!Number.isFinite(pageSize) || pageSize < 1) pageSize = 25;
  if (pageSize > cap) pageSize = cap;
  return { page, pageSize, offset: (page - 1) * pageSize };
}

function leadOrderSql(filters = {}) {
  const column = LEAD_SORTS[String(filters.sort || 'queue_at')] || LEAD_SORTS.queue_at;
  const direction = String(filters.order || 'asc').toLowerCase() === 'desc' ? 'DESC' : 'ASC';
  return `${column} ${direction}, la.id ASC`;
}

function appendSharedLeadFilters(filters, where, params, extraJoin) {
  let join = extraJoin || '';
  if (filters.city) {
    join += ` LEFT JOIN ${TABLES.USER_PROFILES} upf ON upf.user_id = la.user_id `;
    where += ' AND upf.city = ?';
    params.push(filters.city);
  }
  if (filters.from) {
    where += ' AND la.queue_at >= ?';
    params.push(`${filters.from} 00:00:00`);
  }
  if (filters.to) {
    where += ' AND la.queue_at <= ?';
    params.push(`${filters.to} 23:59:59`);
  }
  if (filters.applicationStatus) {
    where += ' AND la.application_status = ?';
    params.push(filters.applicationStatus);
  }
  if (filters.verificationStatus) {
    where += ' AND u.reference_verification_status = ?';
    params.push(filters.verificationStatus);
  }
  if (filters.customerId) {
    where += ' AND u.customer_code = ?';
    params.push(String(filters.customerId).toUpperCase());
  }
  if (filters.productId) {
    where += ' AND la.product_id = ?';
    params.push(Number(filters.productId));
  }
  const search = String(filters.search || '').trim().slice(0, 80);
  if (search) {
    const like = `%${search.replace(/[%_\\]/g, '')}%`;
    where += ' AND (la.lead_id LIKE ? OR la.loan_account_number LIKE ? OR u.customer_code LIKE ? OR u.mobile LIKE ? OR up.full_name LIKE ?)';
    params.push(like, like, like, like, like);
  }
  return { where, extraJoin: join };
}

async function queryLeadPage({
  openStatuses,
  where,
  params,
  extraJoin = '',
  extraSelect = '',
  filters = {},
  maxPageSize = 50,
}) {
  const { page, pageSize, offset } = reportPage(filters, maxPageSize);
  const bound = [...openStatuses, ...params];
  const fromSql = `
     FROM ${TABLES.LOAN_APPLICATIONS} la
     JOIN ${TABLES.USERS} u ON u.id = la.user_id
     LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = u.id
     ${extraJoin}
     WHERE la.application_status IN (${inList(openStatuses)})
     ${where}`;
  const countRow = await db.query(`SELECT COUNT(*) AS total ${fromSql}`, bound);
  const leads = await db.queryAll(
    `SELECT
        la.id, la.lead_id, la.loan_account_number, la.application_status,
        la.created_at, la.submitted_at, la.queue_at, la.assigned_to, la.assigned_at,
        la.credit_assigned_to, la.credit_assigned_at,
        la.underwriter_assigned_to, la.ops_assigned_to,
        u.customer_code, u.mobile, up.full_name AS customer_name, up.city,
        tele.full_name AS telecaller_name,
        cm.full_name AS credit_manager_name,
        uw.full_name AS underwriter_name,
        ops.full_name AS ops_name
        ${extraSelect}
     FROM ${TABLES.LOAN_APPLICATIONS} la
     JOIN ${TABLES.USERS} u ON u.id = la.user_id
     LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = u.id
     LEFT JOIN ${TABLES.ADMINS} tele ON tele.id = la.assigned_to
     LEFT JOIN ${TABLES.ADMINS} cm ON cm.id = la.credit_assigned_to
     LEFT JOIN ${TABLES.ADMINS} uw ON uw.id = la.underwriter_assigned_to
     LEFT JOIN ${TABLES.ADMINS} ops ON ops.id = la.ops_assigned_to
     ${extraJoin}
     WHERE la.application_status IN (${inList(openStatuses)})
     ${where}
     ORDER BY ${leadOrderSql(filters)}
     LIMIT ? OFFSET ?`,
    [...bound, pageSize, offset]
  );
  return {
    leads: leads || [],
    total: Number(countRow?.total || 0),
    page,
    pageSize,
  };
}

async function listUnassigned({
  ownerColumn,
  openStatuses,
  filters = {},
  extraSelect = '',
  extraJoin = '',
  maxPageSize = 50,
}) {
  const params = [];
  const assignmentStatus = String(filters.assignmentStatus || '').toLowerCase();
  let where = '';

  // Determine filtering for the target owner column
  if (filters.creditManagerId && ownerColumn === 'credit_assigned_to') {
    where += ' AND la.credit_assigned_to = ?';
    params.push(Number(filters.creditManagerId));
  } else if (filters.telecallerId && ownerColumn === 'assigned_to') {
    where += ' AND la.assigned_to = ?';
    params.push(Number(filters.telecallerId));
  } else if (filters.underwriterId && ownerColumn === 'underwriter_assigned_to') {
    where += ' AND la.underwriter_assigned_to = ?';
    params.push(Number(filters.underwriterId));
  } else if (filters.opsManagerId && ownerColumn === 'ops_assigned_to') {
    where += ' AND la.ops_assigned_to = ?';
    params.push(Number(filters.opsManagerId));
  } else if (assignmentStatus === 'assigned') {
    where += ` AND (la.${ownerColumn} IS NOT NULL AND la.${ownerColumn} > 0)`;
  } else if (assignmentStatus === 'all') {
    // Show all matching open leads (both assigned and unassigned)
  } else {
    // Default: unassigned
    where += ` AND (la.${ownerColumn} IS NULL OR la.${ownerColumn} = 0)`;
  }

  // Cross-owner filters (when filtering by other owners)
  if (filters.telecallerId && ownerColumn !== 'assigned_to') {
    where += ' AND la.assigned_to = ?';
    params.push(Number(filters.telecallerId));
  }
  if (filters.creditManagerId && ownerColumn !== 'credit_assigned_to') {
    where += ' AND la.credit_assigned_to = ?';
    params.push(Number(filters.creditManagerId));
  }
  if (filters.underwriterId && ownerColumn !== 'underwriter_assigned_to') {
    where += ' AND la.underwriter_assigned_to = ?';
    params.push(Number(filters.underwriterId));
  }
  if (filters.opsManagerId && ownerColumn !== 'ops_assigned_to') {
    where += ' AND la.ops_assigned_to = ?';
    params.push(Number(filters.opsManagerId));
  }

  const shared = appendSharedLeadFilters(filters, where, params, extraJoin);
  return queryLeadPage({
    openStatuses,
    where: shared.where,
    params,
    extraJoin: shared.extraJoin,
    extraSelect,
    filters,
    maxPageSize,
  });
}

async function listAssignedByOwner({
  ownerColumn,
  openStatuses,
  ownerId,
  filters = {},
  extraSelect = '',
  extraJoin = '',
  maxPageSize = 50,
}) {
  const paging = reportPage(filters, maxPageSize);
  const owner = Number(ownerId);
  if (!owner) return { leads: [], total: 0, page: paging.page, pageSize: paging.pageSize };

  const params = [owner];
  let where = ` AND la.${ownerColumn} = ?`;
  const shared = appendSharedLeadFilters(filters, where, params, extraJoin);
  return queryLeadPage({
    openStatuses,
    where: shared.where,
    params,
    extraJoin: shared.extraJoin,
    extraSelect,
    filters,
    maxPageSize,
  });
}

function parseReportQuery(query = {}) {
  return {
    city: query.city || null,
    from: query.from || query.startDate || null,
    to: query.to || query.endDate || null,
    creditManagerId: query.creditManagerId || query.credit_manager_id || null,
    telecallerId: query.telecallerId || query.telecaller_id || query.assigned_to || null,
    underwriterId: query.underwriterId || query.underwriter_id || null,
    opsManagerId: query.opsManagerId || query.ops_manager_id || query.ops_assigned_to || null,
    leadStatus: query.leadStatus || query.lead_status || null,
    applicationStatus: query.applicationStatus || query.status || null,
    assignmentStatus: query.assignmentStatus || query.assignment_status || null,
    verificationStatus: query.verificationStatus || query.verification_status || null,
    offerStatus: query.offerStatus || query.offer_status || null,
    disbursalStatus: query.disbursalStatus || query.disbursal_status || null,
    customerId: query.customerId || query.customer_code || null,
    productId: query.productId || query.product_id || null,
    search: query.search || null,
    page: query.page || 1,
    pageSize: query.pageSize || query.page_size || 25,
    sort: query.sort || 'queue_at',
    order: query.order || 'asc',
  };
}

function applyReportFilters(filters = {}, { dateColumn = 'la.queue_at' } = {}) {
  const params = [];
  let extraJoin = '';
  let extraWhere = '';

  if (filters.city) {
    extraJoin += ` LEFT JOIN ${TABLES.USER_PROFILES} upf ON upf.user_id = la.user_id `;
    extraWhere += ' AND upf.city = ?';
    params.push(filters.city);
  }
  if (filters.from) {
    extraWhere += ` AND ${dateColumn} >= ?`;
    params.push(`${filters.from} 00:00:00`);
  }
  if (filters.to) {
    extraWhere += ` AND ${dateColumn} <= ?`;
    params.push(`${filters.to} 23:59:59`);
  }
  if (filters.creditManagerId) {
    extraWhere += ' AND la.credit_assigned_to = ?';
    params.push(Number(filters.creditManagerId));
  }
  if (filters.telecallerId) {
    extraWhere += ' AND la.assigned_to = ?';
    params.push(Number(filters.telecallerId));
  }
  if (filters.underwriterId) {
    extraWhere += ' AND la.underwriter_assigned_to = ?';
    params.push(Number(filters.underwriterId));
  }
  if (filters.opsManagerId) {
    extraWhere += ' AND la.ops_assigned_to = ?';
    params.push(Number(filters.opsManagerId));
  }
  if (filters.applicationStatus || filters.leadStatus) {
    extraWhere += ' AND la.application_status = ?';
    params.push(filters.applicationStatus || filters.leadStatus);
  }
  if (filters.assignmentStatus === 'unassigned') {
    extraWhere += ' AND (la.assigned_to IS NULL OR la.assigned_to = 0)';
  } else if (filters.assignmentStatus === 'assigned') {
    extraWhere += ' AND la.assigned_to IS NOT NULL AND la.assigned_to > 0';
  }
  if (filters.verificationStatus) {
    extraWhere += ' AND u.reference_verification_status = ?';
    params.push(filters.verificationStatus);
  }
  if (filters.offerStatus) {
    extraWhere += ' AND la.application_status = ?';
    params.push(filters.offerStatus);
  }
  if (filters.disbursalStatus) {
    extraWhere += ' AND la.application_status = ?';
    params.push(filters.disbursalStatus);
  }
  if (filters.customerId) {
    extraWhere += ' AND u.customer_code = ?';
    params.push(String(filters.customerId).toUpperCase());
  }
  if (filters.productId) {
    extraWhere += ' AND la.product_id = ?';
    params.push(Number(filters.productId));
  }

  return { extraJoin, extraWhere, params };
}

async function listStaffByRole(roleCodes) {
  const codes = Array.isArray(roleCodes) ? roleCodes : [roleCodes];
  return db.queryAll(
    `SELECT a.id, a.full_name, a.email, a.status
     FROM ${TABLES.ADMINS} a
     JOIN ${TABLES.ROLES} r ON a.role_id = r.id
     WHERE r.role_code IN (${inList(codes)})
     ORDER BY a.full_name ASC`,
    codes
  );
}

async function listCities() {
  const cities = await db.queryAll(
    `SELECT DISTINCT up.city AS city
     FROM ${TABLES.USER_PROFILES} up
     WHERE up.city IS NOT NULL AND up.city != ''
     ORDER BY up.city ASC
     LIMIT 200`
  );
  return (cities || []).map((c) => c.city);
}

module.exports = {
  inList,
  balancedDistribute,
  leastLoadedDistribute,
  activeStaffByRole,
  activeCreditManagersByBucket,
  recordAssignmentsBatch,
  assignOwner,
  autoAssignOwners,
  assignNextOwnerIfUnassigned,
  listUnassigned,
  listAssignedByOwner,
  parseReportQuery,
  applyReportFilters,
  listStaffByRole,
  listCities,
  duplicateAssignError,
};
