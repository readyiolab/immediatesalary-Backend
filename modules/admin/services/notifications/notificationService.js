const socket = require('../../../../utils/infra/socket');

const META_COLUMNS = [
  'id',
  'user_id',
  'lead_id',
  'loan_account_number',
  'application_status',
  'customer_status',
  'internal_status',
  'mandate_status',
  'esign_status',
  'credit_assigned_to',
  'underwriter_assigned_to',
  'ops_assigned_to',
  'assigned_to',
  'status_updated_at',
].join(', ');

/**
 * Real-time customer and staff status updates over Socket.io.
 * Cache versions are bumped before any emit so a follow-up GET cannot return the previous status.
 */
class AdminNotificationService {
  async publishApplicationStatusChange(input = {}) {
    const applicationId = input.applicationId;
    if (!applicationId) return;

    const db = require('../../../../config/database');
    const TABLES = require('../../../../config/tables');
    let row = null;
    try {
      row = await db.select(TABLES.LOAN_APPLICATIONS, META_COLUMNS, 'id = ?', [applicationId]);
    } catch (err) {
      console.error('[Realtime] application lookup failed:', err.message);
    }

    const userId = input.userId || row?.user_id || null;
    const actorAdminId = input.adminId || null;

    try {
      const { clearApplicationDetailCache } = require('../applications/applicationCache');
      const { clearApplicationStakeholderCaches, clearCache } = require('../../../../middleware/cacheMiddleware');
      clearApplicationDetailCache(applicationId);
      await clearApplicationStakeholderCaches(applicationId, actorAdminId ? [actorAdminId] : []);
      if (userId) await clearCache(userId, { shared: false });
    } catch (err) {
      console.error('[Realtime] cache clear failed:', err.message);
    }

    const { publicLoanRef } = require('../../../../utils/identity/customerIdentity');
    const payload = {
      applicationId: Number(applicationId),
      appNumber: input.appNumber || publicLoanRef(row || {}) || null,
      leadId: row?.lead_id || null,
      loanAccountNumber: row?.loan_account_number || null,
      oldStatus: input.oldStatus || input.previousStatus || null,
      newStatus: input.newStatus || row?.application_status || null,
      customerStatus: row?.customer_status || null,
      internalStatus: row?.internal_status || null,
      mandateStatus: row?.mandate_status || null,
      esignStatus: row?.esign_status || null,
      statusUpdatedAt: row?.status_updated_at || null,
      reason: input.reason || null,
      timestamp: Date.now(),
    };

    if (userId) {
      socket.sendToUser(userId, 'status_update', payload);
      socket.sendToUser(userId, 'DASHBOARD_STATUS_CHANGED', payload);
    }

    const adminPayload = {
      ...payload,
      creditAssignedTo: row?.credit_assigned_to || null,
      underwriterAssignedTo: row?.underwriter_assigned_to || null,
      opsAssignedTo: row?.ops_assigned_to || null,
      assignedTo: row?.assigned_to || null,
      actorAdminId: actorAdminId || null,
    };
    socket.broadcast('APPLICATION_UPDATED', adminPayload);
    socket.sendToApplication(applicationId, 'APPLICATION_UPDATED', adminPayload);
    const assigneeIds = new Set(
      [row?.credit_assigned_to, row?.underwriter_assigned_to, row?.ops_assigned_to, row?.assigned_to]
        .map((id) => Number(id))
        .filter((id) => Number.isFinite(id) && id > 0)
    );
    assigneeIds.forEach((id) => socket.sendToAdmin(id, 'QUEUE_UPDATED', adminPayload));
  }

  async notifyStatusChange(applicationId, appNumber, oldStatus, newStatus, userId = null) {
    return this.publishApplicationStatusChange({
      applicationId,
      appNumber,
      oldStatus,
      newStatus,
      userId,
    });
  }
}

module.exports = new AdminNotificationService();
