
const db = require('../../config/database');
const { v4: uuidv4 } = require('uuid');

/**
 * EventService: Handles recording of immutable events for the audit trail.
 */
class EventService {
    /**
     * Record a new event in the event stream.
     * 
     * @param {Object} params - The event parameters
     * @param {string} params.eventType - Type of event (e.g., LOAN_SUBMITTED)
     * @param {string} params.targetTable - Table being affected
     * @param {number} params.targetId - ID of the record in the target table
     * @param {number} [params.userId] - Borrower/User ID
     * @param {number} [params.adminId] - Admin ID (if performed by admin)
     * @param {Object} params.payload - The data snapshot at the time of event
     * @param {Object} [params.metadata] - System metadata (IP, User Agent, etc.)
     */
    async recordEvent({
        eventType,
        targetTable,
        targetId,
        userId = null,
        adminId = null,
        payload,
        metadata = {}
    }) {
        try {
            const eventUuid = uuidv4();

            const eventData = {
                event_uuid: eventUuid,
                event_type: eventType,
                target_table: targetTable,
                target_id: targetId,
                user_id: userId,
                admin_id: adminId,
                payload: JSON.stringify(payload),
                metadata: JSON.stringify({
                    ...metadata,
                    timestamp: new Date().toISOString()
                })
            };

            await db.insert('tbl_event_stream', eventData);

            console.log(`[EventStream] Recorded ${eventType} for ${targetTable}:${targetId}`);
            return eventUuid;
        } catch (error) {
            console.error('[EventStream] Failed to record event:', error);
            // We don't throw here to avoid breaking the main transaction, 
            // but in a strict fintech environment, we might want to.
            return null;
        }
    }

    /**
     * Retrieve the event history for a specific target.
     */
    async getEventHistory(targetTable, targetId) {
        return await db.queryAll(
            `SELECT * FROM tbl_event_stream 
       WHERE target_table = ? AND target_id = ? 
       ORDER BY created_at ASC`,
            [targetTable, targetId]
        );
    }
}

module.exports = new EventService();
