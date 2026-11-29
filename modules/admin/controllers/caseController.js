const db = require('../../../config/database');
const { getDbTimestamp } = require('../../../utils/common/helpers');
const auditLogger = require('../../../services/audit/auditLogger');

class CaseController {
    /**
     * Create a new Case / Ticket
     */
    async createCase(req, res) {
        try {
            const { loanApplicationId, userId, category, subject, description, priority = 'medium' } = req.body;
            const createdBy = req.admin?.id || null; // Ensure you have admin context

            // Generate human-readable ticket number
            const ticketNumber = `TKT-${Date.now().toString().slice(-6)}-${Math.floor(Math.random() * 100)}`;

            // Determine SLA due date based on priority
            const slaMs = priority === 'critical' ? (2 * 60 * 60 * 1000) : (48 * 60 * 60 * 1000); // 2hr for critical, 48hr others
            const slaDueAt = new Date(Date.now() + slaMs);

            const result = await db.insert('tbl_cases', {
                ticket_number: ticketNumber,
                loan_application_id: loanApplicationId || null,
                user_id: userId || null,
                category,
                priority,
                subject,
                description,
                created_by_admin: createdBy,
                sla_due_at: slaDueAt
            });

            // ------------------------
            // Audit Logging
            // ------------------------
            if (createdBy) {
                await auditLogger.logAction(
                    createdBy,
                    'create_case',
                    'tbl_cases',
                    result.insertId,
                    null,
                    { ticket_number: ticketNumber, priority, subject },
                    req.ip
                );
            }

            res.status(201).json({ 
                success: true, 
                message: 'Case created successfully', 
                ticketNumber, 
                caseId: result.insertId 
            });
        } catch (error) {
            console.error('Error creating case:', error);
            res.status(500).json({ success: false, message: 'Failed to create case' });
        }
    }

    /**
     * Fetch all cases with filtering and pagination
     */
    async getCases(req, res) {
        try {
            const { status, assignedTo, priority, search } = req.query;
            const { sanitizeSearchQuery } = require('../../../utils/common/helpers');

            const page = Math.max(1, parseInt(req.query.page, 10) || 1);
            const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
            const offset = (page - 1) * limit;

            let whereSql = ' WHERE 1=1';
            const params = [];

            if (status) { whereSql += ' AND status = ?'; params.push(status); }
            if (assignedTo) { whereSql += ' AND assigned_to_admin = ?'; params.push(assignedTo); }
            if (priority) { whereSql += ' AND priority = ?'; params.push(priority); }

            if (search) {
                const cleanSearch = sanitizeSearchQuery(search);
                if (cleanSearch) {
                    whereSql += ' AND (ticket_number = ? OR ticket_number LIKE ? OR subject LIKE ?)';
                    params.push(cleanSearch, `${cleanSearch}%`, `%${cleanSearch}%`);
                }
            }

            const columns = `id, ticket_number, loan_application_id, user_id, category, priority, status, subject, description, assigned_to_admin, created_by_admin, sla_due_at, escalated_at, resolved_at, created_at, updated_at`;

            const [countRow, cases] = await Promise.all([
                db.query(`SELECT COUNT(*) AS total FROM tbl_cases${whereSql}`, params),
                db.queryAll(
                    `SELECT ${columns} FROM tbl_cases${whereSql} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
                    [...params, limit, offset]
                )
            ]);

            const total = Number(countRow?.total || 0);

            res.json({
                success: true,
                cases,
                pagination: {
                    page,
                    limit,
                    total,
                    totalPages: Math.ceil(total / limit) || 1
                }
            });
        } catch (error) {
            console.error('Error fetching cases:', error);
            res.status(500).json({ success: false, message: 'Failed to fetch cases' });
        }
    }

    /**
     * Assign case to specific admin
     */
    async assignCase(req, res) {
        try {
            const { caseId } = req.params;
            const { assignedToAdmin } = req.body;
            const adminId = req.admin?.id || null;

            await db.update('tbl_cases', { 
                assigned_to_admin: assignedToAdmin, 
                status: 'in_progress', 
                updated_at: getDbTimestamp() 
            }, 'id = ?', [caseId]);
            
            if (adminId) {
                await auditLogger.logAction(adminId, 'assign_case', 'tbl_cases', caseId, null, { assigned_to: assignedToAdmin }, req.ip);
            }

            res.json({ success: true, message: 'Case assigned successfully' });
        } catch (error) {
            console.error('Error assigning case:', error);
            res.status(500).json({ success: false, message: 'Failed to assign case' });
        }
    }

    /**
     * Comment on a case
     */
    async addComment(req, res) {
        try {
            const { caseId } = req.params;
            const { commentText, commentType = 'public' } = req.body;
            const adminId = req.admin?.id || req.user?.id || null;

            if (!caseId || !commentText) {
                return res.status(400).json({ success: false, message: 'Missing caseId or commentText' });
            }

            console.log(`[CaseController] Adding comment to case ${caseId} by admin ${adminId}`);

            await db.insert('tbl_case_comments', {
                case_id: caseId,
                admin_id: adminId,
                comment_type: commentType,
                comment_text: commentText
            });

            if (adminId) {
                await auditLogger.logAction(adminId, 'add_case_comment', 'tbl_cases', caseId, null, { commentType }, req.ip);
            }

            res.status(201).json({ success: true, message: 'Comment added' });
        } catch (error) {
            console.error('Error adding comment:', error);
            res.status(500).json({ success: false, message: 'Failed to add comment' });
        }
    }

    /**
     * Cron Job: Escalates tickets that have breached their SLA
     */
    async escalateBreachedCases() {
        try {
            const now = getDbTimestamp();
            const result = await db.query(`
                UPDATE tbl_cases 
                SET status = 'escalated', escalated_at = ?, updated_at = ?
                WHERE status IN ('open', 'in_progress') 
                  AND sla_due_at < NOW() 
                  AND escalated_at IS NULL
            `, [now, now]);

            const affectedRows = result?.affectedRows || result?.affected_rows || 0;
            if (affectedRows > 0) {
                console.log(`[CaseController] Escalated ${affectedRows} breached cases.`);
            }
        } catch (error) {
            console.error('[CaseController] Failed to escalate cases:', error);
        }
    }

    /**
     * Get comments for a specific case
     */
    async getCaseComments(req, res) {
        try {
            const { caseId } = req.params;
            const comments = await db.queryAll(`
                SELECT cc.*, a.full_name as admin_name
                FROM tbl_case_comments cc
                LEFT JOIN tbl_admins a ON cc.admin_id = a.id
                WHERE cc.case_id = ?
                ORDER BY cc.created_at ASC
            `, [caseId]);
            res.json({ success: true, comments });
        } catch (error) {
            console.error('Error fetching case comments:', error);
            res.status(500).json({ success: false, message: 'Failed to fetch comments' });
        }
    }

    /**
     * Resolve a case
     */
    async resolveCase(req, res) {
        try {
            const { caseId } = req.params;
            const { resolutionNotes } = req.body;
            const adminId = req.admin?.id || req.user?.id || null;

            if (!caseId) {
                return res.status(400).json({ success: false, message: 'Case ID is required' });
            }

            await db.update('tbl_cases', {
                status: 'resolved',
                resolution_notes: resolutionNotes || null,
                resolved_at: getDbTimestamp(),
                updated_at: getDbTimestamp()
            }, 'id = ?', [caseId]);

            if (adminId) {
                await auditLogger.logAction(adminId, 'resolve_case', 'tbl_cases', caseId, null, { resolutionNotes }, req.ip);
            }

            res.json({ success: true, message: 'Case resolved successfully' });
        } catch (error) {
            console.error('Error resolving case:', error);
            res.status(500).json({ success: false, message: 'Failed to resolve case' });
        }
    }

    /**
     * Fetch audit logs with filtering
     */
    async getAuditLogs(req, res) {
        try {
            const { adminId, action, startDate, endDate, page = 1, limit = 50 } = req.query;
            const { sanitizeSearchQuery } = require('../../../utils/common/helpers');

            let query = `
                SELECT al.*, a.full_name as admin_name, a.email as admin_email
                FROM tbl_admin_activity_logs al
                LEFT JOIN tbl_admins a ON al.admin_id = a.id
                WHERE 1=1
            `;
            const params = [];

            if (adminId) { 
                const cleanAdminId = sanitizeSearchQuery(adminId);
                if (cleanAdminId) {
                    query += ' AND al.admin_id = ?'; 
                    params.push(cleanAdminId); 
                }
            }
            if (action) { 
                const cleanAction = sanitizeSearchQuery(action);
                if (cleanAction) {
                    query += ' AND al.action = ?'; 
                    params.push(cleanAction); 
                }
            }
            if (startDate) { query += ' AND al.created_at >= ?'; params.push(startDate); }
            if (endDate) { query += ' AND al.created_at <= ?'; params.push(endDate + ' 23:59:59'); }

            // Count for pagination
            const countQuery = query.replace(/SELECT al\.\*[\s\S]*?FROM/i, 'SELECT COUNT(*) as total FROM');
            const countResult = await db.queryAll(countQuery, params);
            const total = countResult?.[0]?.total || 0;

            const offset = (parseInt(page) - 1) * parseInt(limit);
            query += ` ORDER BY al.created_at DESC LIMIT ${parseInt(limit)} OFFSET ${offset}`;

            const logs = await db.queryAll(query, params);
            res.json({ success: true, logs, total, page: parseInt(page), limit: parseInt(limit) });
        } catch (error) {
            console.error('Error fetching audit logs:', error);
            res.status(500).json({ success: false, message: 'Failed to fetch audit logs' });
        }
    }
}

module.exports = new CaseController();
