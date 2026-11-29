/**
 * Reminder Service
 * Handles automated payment reminders via email and notifications
 * 
 * Reminder Schedule:
 * - 3 days before due date
 * - 1 day before due date  
 * - On due date
 * - 1 day after due date (overdue)
 * - Daily after overdue
 */

const db = require('../../../config/database');
const moment = require('moment');
const notificationService = require('../../../services/notification/notificationService');
const { getDbTimestamp, getDbDate } = require('../../../utils/common/helpers');
const { publicLoanRef } = require('../../../utils/identity/customerIdentity');

// ==========================================
// CONSTANTS
// ==========================================
const TABLES = require('../../../config/tables');
const { PENAL_INTEREST_RATE: PENAL_RATE } = require('../../../config/constants');

const REMINDER_TYPES = {
    PRE_DUE_3_DAYS: 'pre_due_3_days',
    PRE_DUE_1_DAY: 'pre_due_1_day',
    DUE_DATE: 'due_date',
    OVERDUE_1_DAY: 'overdue_1_day',
    OVERDUE_DAILY: 'overdue_daily',
    LEGAL_WARNING: 'legal_warning'
};

// ==========================================
// REMINDER SERVICE
// ==========================================

class ReminderService {
    constructor() {
        this.tableEnsured = false;
    }

    /**
     * Initialize reminder logs table if not exists
     */
    async ensureReminderLogTable() {
        if (this.tableEnsured) return;
        await db.query(`
            CREATE TABLE IF NOT EXISTS ${TABLES.REMINDER_LOGS} (
                id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
                repayment_id INT UNSIGNED NOT NULL,
                user_id INT UNSIGNED NOT NULL,
                reminder_type ENUM('pre_due_3_days', 'pre_due_1_day', 'due_date', 'overdue_1_day', 'overdue_daily') NOT NULL,
                channel ENUM('email', 'sms', 'push') NOT NULL,
                status ENUM('sent', 'failed', 'skipped') DEFAULT 'sent',
                error_message TEXT,
                sent_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                INDEX idx_repayment (repayment_id),
                INDEX idx_user (user_id),
                INDEX idx_type_date (reminder_type, sent_at)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
        `);
        this.tableEnsured = true;
    }

    /**
     * Check if a reminder was already sent in this slot (AM or PM)
     * Allows two reminders per day: one in morning (before 12), one in evening (after 12)
     */
    async wasReminderSentInSlot(repaymentId, reminderType) {
        const hour = new Date().getHours();
        const isEvening = hour >= 12;

        const startTime = isEvening
            ? 'CONCAT(CURDATE(), \' 12:00:00\')'
            : 'CONCAT(CURDATE(), \' 00:00:00\')';
        const endTime = isEvening
            ? 'CONCAT(CURDATE(), \' 23:59:59\')'
            : 'CONCAT(CURDATE(), \' 11:59:59\')';

        const existing = await db.query(`
            SELECT id FROM ${TABLES.REMINDER_LOGS}
            WHERE repayment_id = ? 
            AND reminder_type = ?
            AND sent_at BETWEEN ${startTime} AND ${endTime}
            LIMIT 1
        `, [repaymentId, reminderType]);

        return !!(existing && (existing.id || existing.length > 0));
    }

    /**
     * Batch slot checks for a chunk of repayment IDs (one query instead of N).
     * @returns {Set<string>} keys `${repaymentId}:${reminderType}` already sent this slot
     */
    async getSentReminderKeysInSlot(repaymentIds = [], reminderTypes = []) {
        const ids = [...new Set((repaymentIds || []).map(Number).filter(Boolean))];
        const types = [...new Set((reminderTypes || []).filter(Boolean))];
        const sent = new Set();
        if (ids.length === 0 || types.length === 0) return sent;

        const hour = new Date().getHours();
        const isEvening = hour >= 12;
        const startTime = isEvening
            ? 'CONCAT(CURDATE(), \' 12:00:00\')'
            : 'CONCAT(CURDATE(), \' 00:00:00\')';
        const endTime = isEvening
            ? 'CONCAT(CURDATE(), \' 23:59:59\')'
            : 'CONCAT(CURDATE(), \' 11:59:59\')';

        const rows = await db.queryAll(`
            SELECT repayment_id, reminder_type
            FROM ${TABLES.REMINDER_LOGS}
            WHERE repayment_id IN (${ids.map(() => '?').join(',')})
              AND reminder_type IN (${types.map(() => '?').join(',')})
              AND sent_at BETWEEN ${startTime} AND ${endTime}
        `, [...ids, ...types]);

        (rows || []).forEach((r) => sent.add(`${r.repayment_id}:${r.reminder_type}`));
        return sent;
    }

    /**
     * Log reminder sent
     */
    async logReminder(repaymentId, userId, reminderType, channel, status, errorMessage = null) {
        await this.ensureReminderLogTable();
        await db.insert(TABLES.REMINDER_LOGS, {
            repayment_id: repaymentId,
            user_id: userId,
            reminder_type: reminderType,
            channel: channel,
            status: status,
            error_message: errorMessage,
            sent_at: getDbTimestamp()
        });
    }

    /**
     * Get repayment details with user info
     */
    async getRepaymentWithUserDetails(repaymentId) {
        const result = await db.query(`
            SELECT 
                r.*,
                la.lead_id,
                la.loan_account_number,
                la.principal_amount,
                u.email,
                u.mobile,
                up.full_name,
                up.personal_email
            FROM ${TABLES.REPAYMENTS} r
            JOIN ${TABLES.LOAN_APPLICATIONS} la ON r.loan_application_id = la.id
            JOIN ${TABLES.USERS} u ON r.user_id = u.id
            LEFT JOIN ${TABLES.USER_PROFILES} up ON r.user_id = up.user_id
            WHERE r.id = ?
        `, [repaymentId]);

        return result && result.length > 0 ? result[0] : null;
    }

    /**
     * Send pre-due reminder (3 days before)
     */
    async sendPreDue3DaysReminders() {
        await this.ensureReminderLogTable();
        const today = getDbDate();
        const targetDate = moment().add(3, 'days').format('YYYY-MM-DD');

        const repayments = await db.queryAll(`
            SELECT 
                r.id, r.user_id, r.loan_application_id, r.amount, r.due_date,
                la.lead_id,
                la.loan_account_number,
                u.email, u.mobile,
                up.full_name, up.personal_email
            FROM ${TABLES.REPAYMENTS} r
            JOIN ${TABLES.LOAN_APPLICATIONS} la ON r.loan_application_id = la.id
            JOIN ${TABLES.USERS} u ON r.user_id = u.id
            LEFT JOIN ${TABLES.USER_PROFILES} up ON r.user_id = up.user_id
            WHERE r.status = 'pending' AND r.due_date = ?
        `, [targetDate]);

        let sent = 0, failed = 0, skipped = 0;

        for (const rep of repayments) {
            try {
                // Check if already sent today
                if (await this.wasReminderSentInSlot(rep.id, REMINDER_TYPES.PRE_DUE_3_DAYS)) {
                    skipped++;
                    continue;
                }

                const userEmail = rep.personal_email || rep.email;
                const userName = rep.full_name || 'Valued Customer';

                if (userEmail) {
                    await notificationService.sendPreDueReminderEmail(
                        userEmail,
                        userName,
                        publicLoanRef(rep),
                        parseFloat(rep.amount),
                        moment(rep.due_date).format('DD MMM YYYY'),
                        3 // days until due
                    );

                    await this.logReminder(rep.id, rep.user_id, REMINDER_TYPES.PRE_DUE_3_DAYS, 'email', 'sent');
                    sent++;
                }
            } catch (err) {
                console.error(`[REMINDER] Pre-due 3 days failed for repayment ${rep.id}:`, err.message);
                await this.logReminder(rep.id, rep.user_id, REMINDER_TYPES.PRE_DUE_3_DAYS, 'email', 'failed', err.message);
                failed++;
            }
        }

        return { type: 'pre_due_3_days', date: today, targetDate, sent, failed, skipped, total: repayments.length };
    }

    /**
     * Send pre-due reminder (1 day before)
     */
    async sendPreDue1DayReminders() {
        await this.ensureReminderLogTable();
        const today = getDbDate();
        const targetDate = moment().add(1, 'days').format('YYYY-MM-DD');

        const repayments = await db.queryAll(`
            SELECT 
                r.id, r.user_id, r.loan_application_id, r.amount, r.due_date,
                la.lead_id,
                la.loan_account_number,
                u.email, u.mobile,
                up.full_name, up.personal_email
            FROM ${TABLES.REPAYMENTS} r
            JOIN ${TABLES.LOAN_APPLICATIONS} la ON r.loan_application_id = la.id
            JOIN ${TABLES.USERS} u ON r.user_id = u.id
            LEFT JOIN ${TABLES.USER_PROFILES} up ON r.user_id = up.user_id
            WHERE r.status = 'pending' AND r.due_date = ?
        `, [targetDate]);

        let sent = 0, failed = 0, skipped = 0;

        for (const rep of repayments) {
            try {
                if (await this.wasReminderSentInSlot(rep.id, REMINDER_TYPES.PRE_DUE_1_DAY)) {
                    skipped++;
                    continue;
                }

                const userEmail = rep.personal_email || rep.email;
                const userName = rep.full_name || 'Valued Customer';

                if (userEmail) {
                    await notificationService.sendPreDueReminderEmail(
                        userEmail,
                        userName,
                        publicLoanRef(rep),
                        parseFloat(rep.amount),
                        moment(rep.due_date).format('DD MMM YYYY'),
                        1 // days until due
                    );

                    await this.logReminder(rep.id, rep.user_id, REMINDER_TYPES.PRE_DUE_1_DAY, 'email', 'sent');
                    sent++;
                }
            } catch (err) {
                console.error(`[REMINDER] Pre-due 1 day failed for repayment ${rep.id}:`, err.message);
                await this.logReminder(rep.id, rep.user_id, REMINDER_TYPES.PRE_DUE_1_DAY, 'email', 'failed', err.message);
                failed++;
            }
        }

        return { type: 'pre_due_1_day', date: today, targetDate, sent, failed, skipped, total: repayments.length };
    }

    /**
     * Send due date reminders
     */
    async sendDueDateReminders() {
        await this.ensureReminderLogTable();
        const today = getDbDate();

        const repayments = await db.queryAll(`
            SELECT 
                r.id, r.user_id, r.loan_application_id, r.amount, r.due_date,
                la.lead_id,
                la.loan_account_number,
                u.email, u.mobile,
                up.full_name, up.personal_email
            FROM ${TABLES.REPAYMENTS} r
            JOIN ${TABLES.LOAN_APPLICATIONS} la ON r.loan_application_id = la.id
            JOIN ${TABLES.USERS} u ON r.user_id = u.id
            LEFT JOIN ${TABLES.USER_PROFILES} up ON r.user_id = up.user_id
            WHERE r.status = 'pending' AND r.due_date = CURDATE()
        `);

        let sent = 0, failed = 0, skipped = 0;

        for (const rep of repayments) {
            try {
                if (await this.wasReminderSentInSlot(rep.id, REMINDER_TYPES.DUE_DATE)) {
                    skipped++;
                    continue;
                }

                const userEmail = rep.personal_email || rep.email;
                const userName = rep.full_name || 'Valued Customer';

                if (userEmail) {
                    await notificationService.sendDueDateReminderEmail(
                        userEmail,
                        userName,
                        publicLoanRef(rep),
                        parseFloat(rep.amount),
                        moment(rep.due_date).format('DD MMM YYYY')
                    );

                    await this.logReminder(rep.id, rep.user_id, REMINDER_TYPES.DUE_DATE, 'email', 'sent');
                    sent++;
                }
            } catch (err) {
                console.error(`[REMINDER] Due date failed for repayment ${rep.id}:`, err.message);
                await this.logReminder(rep.id, rep.user_id, REMINDER_TYPES.DUE_DATE, 'email', 'failed', err.message);
                failed++;
            }
        }

        return { type: 'due_date', date: today, sent, failed, skipped, total: repayments.length };
    }

    /**
     * Send overdue reminders (1 day after and daily thereafter)
     * Aligned with new Recovery Path:
     * - Day 1-3: Soft Reminders
     * - Day 4-7: Agent Escalation Warning
     * - Day 10+: Field Visit Warning
     * - Day 30+: Final Legal & Bureau reporting
     */
    async sendOverdueReminders() {
        await this.ensureReminderLogTable();
        const today = getDbDate();
        const CHUNK_SIZE = 500;
        let sent = 0;
        let failed = 0;
        let skipped = 0;
        let total = 0;
        let lastId = 0;

        // Process in keyset chunks — never load the full overdue set into Node
        for (;;) {
            const repayments = await db.queryAll(`
                SELECT 
                    r.id, r.user_id, r.loan_application_id, r.amount, r.due_date,
                    r.penalty_component,
                    DATEDIFF(CURDATE(), r.due_date) as days_overdue,
                    la.lead_id,
                la.loan_account_number,
                    u.email, u.mobile,
                    up.full_name, up.personal_email,
                    up.city, up.address
                FROM ${TABLES.REPAYMENTS} r
                JOIN ${TABLES.LOAN_APPLICATIONS} la ON r.loan_application_id = la.id
                JOIN ${TABLES.USERS} u ON r.user_id = u.id
                LEFT JOIN ${TABLES.USER_PROFILES} up ON r.user_id = up.user_id
                WHERE r.status = 'pending'
                  AND r.due_date < CURDATE()
                  AND r.payment_date IS NULL
                  AND r.id > ?
                ORDER BY r.id ASC
                LIMIT ${CHUNK_SIZE}
            `, [lastId]);

            if (!repayments || repayments.length === 0) break;
            total += repayments.length;
            lastId = repayments[repayments.length - 1].id;

            const reminderTypes = repayments.map((rep) =>
                (rep.days_overdue || 1) === 1 ? REMINDER_TYPES.OVERDUE_1_DAY : REMINDER_TYPES.OVERDUE_DAILY
            );
            const sentKeys = await this.getSentReminderKeysInSlot(
                repayments.map((r) => r.id),
                [...new Set([...reminderTypes, REMINDER_TYPES.LEGAL_WARNING])]
            );

            // Batch penalty updates for rows that will be emailed
            const toPenalize = [];
            for (const rep of repayments) {
                const daysOverdue = rep.days_overdue || 1;
                const reminderType =
                    daysOverdue === 1 ? REMINDER_TYPES.OVERDUE_1_DAY : REMINDER_TYPES.OVERDUE_DAILY;
                if (sentKeys.has(`${rep.id}:${reminderType}`)) continue;
                if (!(rep.personal_email || rep.email)) continue;
                const principalAmount = parseFloat(rep.amount);
                const penaltyAmount = principalAmount * PENAL_RATE * daysOverdue;
                toPenalize.push({ id: rep.id, penaltyAmount });
            }

            if (toPenalize.length > 0) {
                const caseSql = toPenalize.map(() => 'WHEN ? THEN ?').join(' ');
                const caseParams = toPenalize.flatMap((r) => [r.id, r.penaltyAmount]);
                const ids = toPenalize.map((r) => r.id);
                await db.query(
                    `UPDATE ${TABLES.REPAYMENTS}
                     SET penalty_component = CASE id ${caseSql} END,
                         updated_at = ?
                     WHERE id IN (${ids.map(() => '?').join(',')})`,
                    [...caseParams, getDbTimestamp(), ...ids]
                );
            }

            for (const rep of repayments) {
                try {
                    const daysOverdue = rep.days_overdue || 1;
                    const reminderType =
                        daysOverdue === 1 ? REMINDER_TYPES.OVERDUE_1_DAY : REMINDER_TYPES.OVERDUE_DAILY;

                    let escalationType = null;
                    if (daysOverdue === 4) escalationType = 'AGENT_ESCALATION';
                    if (daysOverdue === 10) escalationType = 'FIELD_VISIT_WARNING';
                    if (daysOverdue === 30) escalationType = 'FINAL_LEGAL_BUREAU';

                    if (sentKeys.has(`${rep.id}:${reminderType}`)) {
                        skipped++;
                        continue;
                    }

                    const userEmail = rep.personal_email || rep.email;
                    const userName = rep.full_name || 'Valued Customer';
                    const principalAmount = parseFloat(rep.amount);
                    const penaltyAmount = principalAmount * PENAL_RATE * daysOverdue;
                    const totalDue = principalAmount + penaltyAmount;

                    if (userEmail) {
                        if (escalationType) {
                            await notificationService.sendCollectionEscalationEmail(
                                userEmail,
                                userName,
                                publicLoanRef(rep),
                                totalDue,
                                daysOverdue,
                                escalationType,
                                {
                                    principalAmount,
                                    penaltyAmount,
                                    dueDate: moment(rep.due_date).format('DD MMM YYYY'),
                                    address: rep.address,
                                }
                            );
                            await this.logReminder(
                                rep.id,
                                rep.user_id,
                                `escalation_${escalationType.toLowerCase()}`,
                                'email',
                                'sent'
                            );
                        }

                        if (daysOverdue >= 15 && daysOverdue % 5 === 0) {
                            const legalType = REMINDER_TYPES.LEGAL_WARNING;
                            if (!sentKeys.has(`${rep.id}:${legalType}`)) {
                                await notificationService.sendLegalWarningNoticeEmail(
                                    userEmail,
                                    userName,
                                    publicLoanRef(rep),
                                    totalDue,
                                    daysOverdue,
                                    {
                                        principalAmount,
                                        penaltyAmount,
                                        dueDate: moment(rep.due_date).format('DD MMM YYYY'),
                                    }
                                );
                                await this.logReminder(rep.id, rep.user_id, legalType, 'email', 'sent');
                            }
                        }

                        await notificationService.sendOverdueReminderEmail(
                            userEmail,
                            userName,
                            publicLoanRef(rep),
                            principalAmount,
                            penaltyAmount,
                            totalDue,
                            moment(rep.due_date).format('DD MMM YYYY'),
                            daysOverdue
                        );

                        await this.logReminder(rep.id, rep.user_id, reminderType, 'email', 'sent');
                        sent++;
                    }
                } catch (err) {
                    console.error(`[REMINDER] Overdue failed for repayment ${rep.id}:`, err.message);
                    const reminderType =
                        rep.days_overdue === 1 ? REMINDER_TYPES.OVERDUE_1_DAY : REMINDER_TYPES.OVERDUE_DAILY;
                    await this.logReminder(rep.id, rep.user_id, reminderType, 'email', 'failed', err.message);
                    failed++;
                }
            }

            if (repayments.length < CHUNK_SIZE) break;
        }

        return { type: 'overdue', date: today, sent, failed, skipped, total };
    }

    /**
     * Run all reminders - called by scheduler
     */
    async runAllReminders() {
        console.log(`\n[REMINDER SCHEDULER] Starting at ${getDbTimestamp()}`);
        const results = [];

        try {
            // Run all reminder types
            results.push(await this.sendPreDue3DaysReminders());
            results.push(await this.sendPreDue1DayReminders());
            results.push(await this.sendDueDateReminders());
            results.push(await this.sendOverdueReminders());

            // Summary
            const totalSent = results.reduce((sum, r) => sum + r.sent, 0);
            const totalFailed = results.reduce((sum, r) => sum + r.failed, 0);
            const totalSkipped = results.reduce((sum, r) => sum + r.skipped, 0);

            console.log(`[REMINDER SCHEDULER] Completed - Sent: ${totalSent}, Failed: ${totalFailed}, Skipped: ${totalSkipped}`);

            return {
                timestamp: getDbTimestamp(),
                results,
                summary: {
                    totalSent,
                    totalFailed,
                    totalSkipped
                }
            };
        } catch (err) {
            console.error('[REMINDER SCHEDULER] Error:', err);
            throw err;
        }
    }

    /**
     * Get reminder statistics
     */
    async getReminderStats(filters = {}) {
        const { startDate, endDate } = filters;

        let dateFilter = '';
        const params = [];

        if (startDate) {
            dateFilter += ' AND sent_at >= ?';
            params.push(startDate);
        }
        if (endDate) {
            dateFilter += ' AND sent_at <= ?';
            params.push(endDate + ' 23:59:59');
        }

        await this.ensureReminderLogTable();

        const stats = await db.queryAll(`
            SELECT 
                reminder_type,
                channel,
                status,
                COUNT(*) as count
            FROM ${TABLES.REMINDER_LOGS}
            WHERE 1=1 ${dateFilter}
            GROUP BY reminder_type, channel, status
            ORDER BY reminder_type, channel
        `, params);

        const totalByType = await db.queryAll(`
            SELECT 
                reminder_type,
                COUNT(*) as total,
                SUM(CASE WHEN status = 'sent' THEN 1 ELSE 0 END) as sent,
                SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) as failed,
                SUM(CASE WHEN status = 'skipped' THEN 1 ELSE 0 END) as skipped
            FROM ${TABLES.REMINDER_LOGS}
            WHERE 1=1 ${dateFilter}
            GROUP BY reminder_type
        `, params);

        return {
            detailed: stats,
            byType: totalByType,
            period: { startDate, endDate }
        };
    }
}

module.exports = new ReminderService();
