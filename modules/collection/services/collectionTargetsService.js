const db = require('../../../config/database');
const TABLES = require('../../../config/tables');
const { getDbDate, getDbTimestamp } = require('../../../utils/common/helpers');

function num(v) {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : 0;
}

async function upsertTarget({
  adminId,
  periodType,
  periodStart,
  periodEnd,
  targetAmount,
  targetVisits = 0,
  createdBy,
}) {
  const type = String(periodType || 'daily').toLowerCase();
  if (!['daily', 'weekly', 'monthly'].includes(type)) {
    throw new Error('periodType must be daily, weekly, or monthly');
  }
  if (!periodStart || !periodEnd) throw new Error('periodStart and periodEnd are required');
  const amount = num(targetAmount);
  if (amount < 0) throw new Error('targetAmount must be >= 0');

  const existing = await db.query(
    `SELECT id FROM ${TABLES.COLLECTION_TARGETS}
     WHERE admin_id = ? AND period_type = ? AND period_start = ?
     LIMIT 1`,
    [adminId, type, periodStart]
  ).catch(() => null);

  if (existing?.id) {
    await db.update(
      TABLES.COLLECTION_TARGETS,
      {
        period_end: periodEnd,
        target_amount: amount,
        target_visits: Math.max(0, parseInt(targetVisits, 10) || 0),
        updated_at: getDbTimestamp(),
      },
      'id = ?',
      [existing.id]
    );
    return { id: existing.id, updated: true };
  }

  const insert = await db.insert(TABLES.COLLECTION_TARGETS, {
    admin_id: adminId,
    period_type: type,
    period_start: periodStart,
    period_end: periodEnd,
    target_amount: amount,
    target_visits: Math.max(0, parseInt(targetVisits, 10) || 0),
    created_by: createdBy || null,
  });
  return { id: insert.insertId, updated: false };
}

async function listTargets({ adminId = null, periodType = null, asOf = null } = {}) {
  const date = asOf || getDbDate();
  const params = [date, date];
  let sql = `
    SELECT t.*, a.full_name AS collector_name
    FROM ${TABLES.COLLECTION_TARGETS} t
    LEFT JOIN ${TABLES.ADMINS} a ON a.id = t.admin_id
    WHERE t.period_start <= ? AND t.period_end >= ?`;
  if (adminId) {
    sql += ' AND t.admin_id = ?';
    params.push(adminId);
  }
  if (periodType) {
    sql += ' AND t.period_type = ?';
    params.push(String(periodType).toLowerCase());
  }
  sql += ' ORDER BY t.period_start DESC, t.admin_id ASC';
  return db.queryAll(sql, params).catch(() => []);
}

async function getTargetProgress({ adminId, periodStart, periodEnd }) {
  const collected = await db.query(
    `SELECT COALESCE(SUM(cp.collected_amount), 0) AS collected_amount,
            COUNT(*) AS punch_count
     FROM ${TABLES.COLLECTION_PUNCHES} cp
     WHERE cp.requested_by = ?
       AND cp.status = 'approved'
       AND cp.collection_date >= ?
       AND cp.collection_date <= ?`,
    [adminId, periodStart, periodEnd]
  ).catch(() => ({ collected_amount: 0, punch_count: 0 }));

  return {
    collectedAmount: num(collected?.collected_amount),
    punchCount: Number(collected?.punch_count || 0),
  };
}

module.exports = {
  upsertTarget,
  listTargets,
  getTargetProgress,
};
