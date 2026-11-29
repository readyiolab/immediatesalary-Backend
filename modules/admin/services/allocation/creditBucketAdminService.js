const db = require('../../../../config/database');
const TABLES = require('../../../../config/tables');
const { BUCKET_CODES, BUCKET_COLUMN } = require('./creditBucketClassifier');

async function listCreditManagerBuckets() {
  return db.queryAll(
    `SELECT a.id, a.full_name, a.email, a.mobile,
            COALESCE(cb.bucket_fresh, 1) AS bucket_fresh,
            COALESCE(cb.bucket_repeat, 1) AS bucket_repeat,
            COALESCE(cb.bucket_sanctional, 0) AS bucket_sanctional,
            cb.updated_at
     FROM ${TABLES.ADMINS} a
     JOIN ${TABLES.ROLES} r ON r.id = a.role_id
     LEFT JOIN ${TABLES.CREDIT_MANAGER_BUCKETS} cb ON cb.admin_id = a.id
     WHERE r.role_code = 'credit_manager' AND a.status = 'active'
     ORDER BY a.full_name ASC`
  );
}

async function saveCreditManagerBuckets(rows, updatedBy) {
  const now = new Date();
  for (const row of rows || []) {
    const adminId = Number(row.adminId || row.admin_id);
    if (!adminId) continue;
    await db.query(
      `INSERT INTO ${TABLES.CREDIT_MANAGER_BUCKETS}
         (admin_id, bucket_fresh, bucket_repeat, bucket_sanctional, updated_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         bucket_fresh = VALUES(bucket_fresh),
         bucket_repeat = VALUES(bucket_repeat),
         bucket_sanctional = VALUES(bucket_sanctional),
         updated_by = VALUES(updated_by),
         updated_at = VALUES(updated_at)`,
      [
        adminId,
        (row.bucketFresh ?? row.bucket_fresh) ? 1 : 0,
        (row.bucketRepeat ?? row.bucket_repeat) ? 1 : 0,
        (row.bucketSanctional ?? row.bucket_sanctional) ? 1 : 0,
        updatedBy,
        now,
      ]
    );
  }
  return { success: true, updated: (rows || []).length };
}

async function listAllocationHistory({ page = 1, limit = 50, bucket, search } = {}) {
  const p = Math.max(1, parseInt(page, 10));
  const l = Math.min(100, Math.max(1, parseInt(limit, 10)));
  const offset = (p - 1) * l;
  const params = [];
  let where = '1=1';
  if (bucket && BUCKET_CODES.includes(bucket)) {
    where += ' AND h.bucket_code = ?';
    params.push(bucket);
  }
  if (search && String(search).trim()) {
    const q = `%${String(search).trim()}%`;
    where += ' AND (la.lead_id LIKE ? OR la.loan_account_number LIKE ? OR h.lead_id LIKE ?)';
    params.push(q, q, q);
  }

  const countRow = await db.query(
    `SELECT COUNT(*) AS total
     FROM ${TABLES.CREDIT_ALLOCATION_HISTORY} h
     LEFT JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = h.loan_application_id
     WHERE ${where}`,
    params
  );

  const rows = await db.queryAll(
    `SELECT h.*, la.lead_id, la.loan_account_number,
            prev.full_name AS previous_admin_name,
            nxt.full_name AS new_admin_name,
            actor.full_name AS assigned_by_name,
            actor_role_ref.role_code AS assigned_by_role_code,
            actor_role_ref.role_name AS assigned_by_role_name
     FROM ${TABLES.CREDIT_ALLOCATION_HISTORY} h
     LEFT JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = h.loan_application_id
     LEFT JOIN ${TABLES.ADMINS} prev ON prev.id = h.previous_admin_id
     LEFT JOIN ${TABLES.ADMINS} nxt ON nxt.id = h.new_admin_id
     LEFT JOIN ${TABLES.ADMINS} actor ON actor.id = h.assigned_by
     LEFT JOIN ${TABLES.ROLES} actor_role_ref ON actor_role_ref.id = actor.role_id
     WHERE ${where}
     ORDER BY h.id DESC
     LIMIT ? OFFSET ?`,
    [...params, l, offset]
  );

  return {
    history: rows || [],
    pagination: {
      page: p,
      limit: l,
      total: Number(countRow?.total || 0),
      totalPages: Math.ceil(Number(countRow?.total || 0) / l) || 1,
    },
  };
}

/**
 * Effective bucket toggles for a credit manager (matches list COALESCE defaults).
 * @returns {{ fresh: boolean, repeat: boolean, sanctional: boolean }}
 */
async function getCreditManagerBucketFlags(adminId) {
  const row = await db.query(
    `SELECT COALESCE(bucket_fresh, 1) AS bucket_fresh,
            COALESCE(bucket_repeat, 1) AS bucket_repeat,
            COALESCE(bucket_sanctional, 0) AS bucket_sanctional
     FROM ${TABLES.CREDIT_MANAGER_BUCKETS}
     WHERE admin_id = ?`,
    [adminId]
  );
  if (!row) {
    return { fresh: true, repeat: true, sanctional: false };
  }
  return {
    fresh: Number(row.bucket_fresh) === 1,
    repeat: Number(row.bucket_repeat) === 1,
    sanctional: Number(row.bucket_sanctional) === 1,
  };
}

module.exports = {
  listCreditManagerBuckets,
  saveCreditManagerBuckets,
  listAllocationHistory,
  getCreditManagerBucketFlags,
  BUCKET_COLUMN,
};
