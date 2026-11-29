const db = require('../../config/database');

class AuditLogger {
    /**
     * Logs important admin actions for an immutable audit trail
     * @param {Number} adminId ID of the admin performing the action
     * @param {String} actionType A clear string defining the action (e.g., 'approve_settlement')
     * @param {String} targetTable The DB table being modified
     * @param {Number} targetId The ID within the target table
     * @param {Object} oldData The payload before modification
     * @param {Object} newData The payload after modification
     * @param {String} ipAddress Admin's IP
     */
    async logAction(adminId, actionType, targetTable, targetId, oldData, newData, ipAddress = 'unknown') {
        try {
            await db.insert('tbl_admin_activity_logs', {
                admin_id: adminId,
                action_type: actionType,
                target_table: targetTable,
                target_id: targetId,
                old_data: oldData ? JSON.stringify(oldData) : null,
                new_data: newData ? JSON.stringify(newData) : null,
                ip_address: ipAddress
            });
        } catch (error) {
            console.error('Audit Logger failed to save action:', error.message);
        }
    }
}

module.exports = new AuditLogger();
