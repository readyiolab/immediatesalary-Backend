/**
 * Unified application status change audit (tbl_loan_status_history + legacy table).
 */
const db = require('../../../../config/database');
const TABLES = require('../../../../config/tables');
const { getDbTimestamp } = require('../../../../utils/common/helpers');

async function logApplicationStatusChange({
  applicationId,
  previousStatus,
  newStatus,
  adminId = null,
  userId = null,
  reason = null,
  metadata = null,
}) {
  if (!applicationId || !newStatus) return false;

  try {
    await db.insert('tbl_loan_status_history', {
      loan_application_id: applicationId,
      previous_status: previousStatus || null,
      new_status: newStatus,
      changed_by_admin_id: adminId || null,
      changed_by_user_id: userId || null,
      change_reason: reason || null,
      metadata: metadata ? JSON.stringify(metadata) : null,
    });
  } catch (err) {
    console.error('[StatusAudit] tbl_loan_status_history:', err.message);
  }

  try {
    await db.insert(TABLES.STATUS_HISTORY, {
      application_id: applicationId,
      to_status: newStatus,
      changed_by: adminId || userId || null,
      changed_by_type: adminId ? 'admin' : userId ? 'user' : 'system',
      notes: reason || (previousStatus ? `${previousStatus} → ${newStatus}` : null),
      created_at: getDbTimestamp(),
    });
  } catch (err) {
    console.error('[StatusAudit] tbl_application_status_history:', err.message);
  }

  try {
    const stageEventService = require('./stageEventService');
    await stageEventService.recordFromStatusChange({
      applicationId,
      previousStatus,
      newStatus,
      adminId,
      userId,
      reason,
      metadata,
    });
  } catch (err) {
    console.error('[StatusAudit] stage event:', err.message);
  }

  try {
    const adminNotificationService = require('../../../admin/services/notifications/notificationService');
    await adminNotificationService.publishApplicationStatusChange({
      applicationId,
      previousStatus,
      newStatus,
      adminId,
      userId,
      reason,
    });
  } catch (err) {
    console.error('[StatusAudit] realtime:', err.message);
  }

  return true;
}

async function getApplicationStatusHistory(applicationId, { limit = 50 } = {}) {
  const rows = await db.queryAll(
    `SELECT
       h.id,
       h.previous_status,
       h.new_status,
       h.change_reason,
       h.metadata,
       h.created_at,
       h.changed_by_admin_id,
       h.changed_by_user_id,
       a.full_name AS admin_name,
       r.role_name AS admin_role
     FROM tbl_loan_status_history h
     LEFT JOIN tbl_admins a ON h.changed_by_admin_id = a.id
     LEFT JOIN tbl_roles r ON a.role_id = r.id
     WHERE h.loan_application_id = ?
     ORDER BY h.created_at DESC
     LIMIT ?`,
    [applicationId, parseInt(limit, 10) || 50]
  );

  return (rows || []).map((row) => {
    let metadata = null;
    if (row.metadata) {
      try {
        metadata = typeof row.metadata === 'string' ? JSON.parse(row.metadata) : row.metadata;
      } catch {
        metadata = null;
      }
    }
    return { ...row, metadata };
  });
}

module.exports = {
  logApplicationStatusChange,
  getApplicationStatusHistory,
};
