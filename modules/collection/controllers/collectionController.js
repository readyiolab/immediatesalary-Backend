/**
 * Collection Controller
 * Handles collection-related HTTP requests
 */

const collectionService = require('../services/collectionService');
const collectionPunchService = require('../services/collectionPunchService');
const collectionApprovalSummaryService = require('../services/collectionApprovalSummaryService');
const bureauReportingService = require('../services/bureauReportingService');
const { clearCache } = require('../../../middleware/cacheMiddleware');
const {
    resolveAdminRoleCode,
    isSettlementChecker,
    isSettlementMaker,
    canDownloadPendingCollectionMis,
    isCollectionPunchMaker,
    isCollectionPunchChecker,
    isCollectionPunchElevatedChecker,
} = require('../utils/settlementAuth');
const { canAllocateCollectors } = require('../utils/collectionScope');
const legalNoticeService = require('../services/legalNoticeService');

const LEGAL_NOTICE_ROLES = new Set([
    'super_admin',
    'org_admin',
    'operations_manager',
    'operations',
    'collection_manager',
    'collection_executive',
]);
const LEGAL_NOTICE_SEND_ROLES = new Set(['super_admin', 'org_admin', 'operations_manager']);
const LEGAL_NOTICE_GLOBAL_ROLES = new Set(['super_admin', 'org_admin', 'operations_manager', 'operations']);

async function getLegalNoticeAccess(req, res, requireSend = false) {
    const adminId = Number(req.user?.id || req.admin?.id);
    const roleCode = await resolveAdminRoleCode(
        adminId,
        req.user?.role_code || req.user?.role || req.admin?.role
    );
    const allowed = requireSend ? LEGAL_NOTICE_SEND_ROLES : LEGAL_NOTICE_ROLES;
    if (!adminId || !allowed.has(roleCode)) {
        res.status(403).json({ status: 0, message: 'Permission denied' });
        return null;
    }

    let assignedTo = null;
    if (roleCode === 'collection_executive') {
        assignedTo = [adminId];
    } else if (roleCode === 'collection_manager') {
        const teamIds = await collectionService.listTeamExecutiveIds(adminId);
        assignedTo = [...new Set([adminId, ...(teamIds || []).map(Number).filter(Number.isInteger)])];
    }
    return {
        adminId,
        roleCode,
        assignedTo,
        visibleAdminIds: assignedTo,
        canViewAll: LEGAL_NOTICE_GLOBAL_ROLES.has(roleCode),
    };
}

const getLegalNoticeEligibleLoans = async (req, res) => {
    try {
        const access = await getLegalNoticeAccess(req, res);
        if (!access) return;
        const data = await legalNoticeService.getEligibleLoans({
            page: req.query.page,
            limit: req.query.limit,
            search: req.query.search,
            assignedTo: access.assignedTo,
        });
        res.json({ status: 1, message: 'Eligible overdue accounts loaded', data });
    } catch (error) {
        console.error('Get legal notice eligible loans error:', error);
        res.status(500).json({ status: 0, message: error.message || 'Failed to load eligible accounts' });
    }
};

const createLegalNoticeBatch = async (req, res) => {
    try {
        const access = await getLegalNoticeAccess(req, res);
        if (!access) return;
        const data = await legalNoticeService.createBatch(
            req.body?.loanApplicationIds,
            access.adminId,
            access.assignedTo
        );
        res.status(201).json({ status: 1, message: 'Notice batch prepared for review', data });
    } catch (error) {
        const statusCode = error.statusCode || (error.message?.startsWith('Select between') ? 400 : 500);
        res.status(statusCode).json({ status: 0, message: error.message || 'Failed to prepare notice batch' });
    }
};

const listLegalNoticeBatches = async (req, res) => {
    try {
        const access = await getLegalNoticeAccess(req, res);
        if (!access) return;
        const data = await legalNoticeService.listBatches(
            access.adminId,
            access.canViewAll,
            access.visibleAdminIds
        );
        res.json({ status: 1, message: 'Notice batches loaded', data });
    } catch (error) {
        console.error('List legal notice batches error:', error);
        res.status(500).json({ status: 0, message: error.message || 'Failed to load notice batches' });
    }
};

const getLegalNoticeBatch = async (req, res) => {
    try {
        const access = await getLegalNoticeAccess(req, res);
        if (!access) return;
        const data = await legalNoticeService.getBatch(
            Number(req.params.batchId),
            access.adminId,
            access.canViewAll,
            access.visibleAdminIds
        );
        res.json({ status: 1, message: 'Notice batch loaded', data });
    } catch (error) {
        res.status(error.statusCode || 404).json({ status: 0, message: error.message || 'Failed to load notice batch' });
    }
};

const downloadLegalNoticePdf = async (req, res) => {
    try {
        const access = await getLegalNoticeAccess(req, res);
        if (!access) return;
        const { pdf, filename } = await legalNoticeService.getPdf(
            Number(req.params.batchId),
            Number(req.params.noticeId),
            access.adminId,
            access.canViewAll,
            access.visibleAdminIds
        );
        const safeFilename = filename.replace(/[\r\n"]/g, '_');
        res.set({
            'Content-Type': 'application/pdf',
            'Content-Length': pdf.length,
            'Content-Disposition': `attachment; filename="${safeFilename}"`,
            'Cache-Control': 'private, no-store',
            'X-Content-Type-Options': 'nosniff',
        });
        res.send(pdf);
    } catch (error) {
        const statusCode = error.statusCode || (error.message?.includes('not available') ? 404 : 503);
        res.status(statusCode).json({
            status: 0,
            message: error.message || 'Failed to generate notice PDF. Please try again.',
        });
    }
};

const sendLegalNoticeBatch = async (req, res) => {
    try {
        const access = await getLegalNoticeAccess(req, res, true);
        if (!access) return;
        const data = await legalNoticeService.requestSend(
            Number(req.params.batchId),
            access.adminId,
            access.canViewAll,
            req.body?.confirmed
        );
        res.json({ status: 1, message: 'Notice batch queued for delivery', data });
    } catch (error) {
        const statusCode = error.statusCode || 400;
        res.status(statusCode).json({ status: 0, message: error.message || 'Failed to queue notice batch' });
    }
};

/**
 * @param {object} req
 * @param {{ skipManagerTeam?: boolean }} [opts]
 *   When true, collection_manager skips listTeamExecutiveIds — callers that
 *   immediately null assignedTo for managers (daily/dashboard) avoid a wasted query.
 */
async function resolveCollectionScope(req, opts = {}) {
    const adminId = Number(req.admin?.id || req.user?.id);
    const roleCode = await resolveAdminRoleCode(adminId, req.admin?.role || req.user?.role);
    if (roleCode === 'collection_executive') {
        return { assignedTo: [adminId], roleCode, adminId };
    }
    if (roleCode === 'collection_manager') {
        if (opts.skipManagerTeam) {
            return { assignedTo: null, roleCode, adminId };
        }
        const ids = await collectionService.listTeamExecutiveIds(adminId);
        return { assignedTo: ids, roleCode, adminId };
    }
    const myQueue = req.query.myQueue === 'true' || req.query.myQueue === '1';
    if (myQueue) return { assignedTo: [adminId], roleCode, adminId };
    if (req.query.assignedTo) {
        return { assignedTo: [parseInt(req.query.assignedTo, 10)], roleCode, adminId };
    }
    return { assignedTo: null, roleCode, adminId };
}

/**
 * Get all overdue repayments with penalty calculations
 */
const getOverdueRepayments = async (req, res) => {
    try {
        const {
            userId,
            minDaysOverdue,
            page,
            limit,
            dpdBucket,
            visitRequired,
            startDate,
            endDate,
            search,
            myQueue,
            assignedTo,
            loanLevel,
        } = req.query;

        const scope = await resolveCollectionScope(req);
        const assignedFilter = scope.roleCode === 'collection_manager' ? null : scope.assignedTo;

        const result = await collectionService.getOverdueRepayments({
            userId: userId ? parseInt(userId) : undefined,
            minDaysOverdue: minDaysOverdue != null ? parseInt(minDaysOverdue, 10) : 0,
            page: page ? parseInt(page) : 1,
            limit: limit ? parseInt(limit) : 50,
            dpdBucket,
            visitRequired: visitRequired === 'true',
            startDate: startDate || undefined,
            endDate: endDate || undefined,
            search: search || undefined,
            assignedTo: assignedFilter,
            loanLevel: loanLevel === 'true' || loanLevel === '1',
        });

        res.json({
            status: 1,
            message: 'Overdue repayments fetched successfully',
            data: result
        });
    } catch (error) {
        console.error('Get overdue repayments error:', error);
        res.status(500).json({
            status: 0,
            message: error.message || 'Failed to fetch overdue repayments'
        });
    }
};

/**
 * Get penalty details for a specific repayment
 */
const getPenaltyDetails = async (req, res) => {
    try {
        const { repaymentId } = req.params;

        if (!repaymentId) {
            return res.status(400).json({
                status: 0,
                message: 'Repayment ID is required'
            });
        }

        const result = await collectionService.getPenaltyDetails(parseInt(repaymentId));

        res.json({
            status: 1,
            message: 'Penalty details fetched successfully',
            data: result
        });
    } catch (error) {
        console.error('Get penalty details error:', error);
        res.status(500).json({
            status: 0,
            message: error.message || 'Failed to fetch penalty details'
        });
    }
};

/**
 * Manually trigger penalty calculation (admin only)
 */
const applyDailyPenalties = async (req, res) => {
    try {
        const result = await collectionService.applyDailyPenalties();
        await clearCache('admin_shared');

        res.json({
            status: 1,
            message: 'Daily penalties applied successfully',
            data: result
        });
    } catch (error) {
        console.error('Apply daily penalties error:', error);
        res.status(500).json({
            status: 0,
            message: error.message || 'Failed to apply daily penalties'
        });
    }
};

/**
 * Get borrower contact information
 */
const getBorrowerContact = async (req, res) => {
    try {
        const { userId } = req.params;

        if (!userId) {
            return res.status(400).json({
                status: 0,
                message: 'User ID is required'
            });
        }

        const result = await collectionService.getBorrowerContact(parseInt(userId));

        res.json({
            status: 1,
            message: 'Borrower contact fetched successfully',
            data: result
        });
    } catch (error) {
        console.error('Get borrower contact error:', error);
        res.status(500).json({
            status: 0,
            message: error.message || 'Failed to fetch borrower contact'
        });
    }
};

/**
 * Add collection remark
 */
const addCollectionRemark = async (req, res) => {
    try {
        const { loanApplicationId, userId, remark, remarkType, nextFollowUpDate, promiseAmount, createPtp } = req.body;

        if (!loanApplicationId || !remark) {
            return res.status(400).json({
                status: 0,
                message: 'Loan application ID and remark are required'
            });
        }

        const result = await collectionService.addCollectionRemark({
            loanApplicationId,
            userId,
            adminId: req.admin?.id,
            remark,
            remarkType,
            nextFollowUpDate,
            promiseAmount,
            createPtp,
        });

        await clearCache('admin_shared');

        res.json({
            status: 1,
            message: 'Collection remark added successfully',
            data: result
        });
    } catch (error) {
        console.error('Add collection remark error:', error);
        res.status(500).json({
            status: 0,
            message: error.message || 'Failed to add collection remark'
        });
    }
};

/**
 * Get collection remarks for a loan
 */
const getCollectionRemarks = async (req, res) => {
    try {
        const { loanApplicationId } = req.params;

        if (!loanApplicationId) {
            return res.status(400).json({
                status: 0,
                message: 'Loan application ID is required'
            });
        }

        const result = await collectionService.getCollectionRemarks(parseInt(loanApplicationId));

        res.json({
            status: 1,
            message: 'Collection remarks fetched successfully',
            data: result
        });
    } catch (error) {
        console.error('Get collection remarks error:', error);
        res.status(500).json({
            status: 0,
            message: error.message || 'Failed to fetch collection remarks'
        });
    }
};

/**
 * Update follow-up status
 */
const updateFollowUpStatus = async (req, res) => {
    try {
        const { loanApplicationId, status, nextFollowUpDate, notes } = req.body;

        if (!loanApplicationId || !status) {
            return res.status(400).json({
                status: 0,
                message: 'Loan application ID and status are required'
            });
        }

        const result = await collectionService.updateFollowUpStatus({
            loanApplicationId,
            status,
            nextFollowUpDate,
            adminId: req.admin?.id,
            notes
        });

        await clearCache('admin_shared');

        res.json({
            status: 1,
            message: 'Follow-up status updated successfully',
            data: result
        });
    } catch (error) {
        console.error('Update follow-up status error:', error);
        res.status(500).json({
            status: 0,
            message: error.message || 'Failed to update follow-up status'
        });
    }
};

/**
 * Generate overdue report
 */
const generateOverdueReport = async (req, res) => {
    try {
        const { startDate, endDate, minDaysOverdue } = req.query;

        const result = await collectionService.generateOverdueReport({
            startDate,
            endDate,
            minDaysOverdue: minDaysOverdue ? parseInt(minDaysOverdue) : 1
        });

        res.json({
            status: 1,
            message: 'Overdue report generated successfully',
            data: result
        });
    } catch (error) {
        console.error('Generate overdue report error:', error);
        res.status(500).json({
            status: 0,
            message: error.message || 'Failed to generate overdue report'
        });
    }
};

/**
 * Get collection dashboard statistics
 */
const getCollectionDashboard = async (req, res) => {
    try {
        const { period, startDate, endDate } = req.query;
        const scope = await resolveCollectionScope(req, { skipManagerTeam: true });
        const result = await collectionService.getCollectionDashboard({
            period: period || 'month',
            startDate: startDate || undefined,
            endDate: endDate || undefined,
            assignedTo: scope.roleCode === 'collection_manager' ? null : scope.assignedTo,
        });

        res.json({
            status: 1,
            message: 'Collection dashboard fetched successfully',
            data: result
        });
    } catch (error) {
        console.error('Get collection dashboard error:', error);
        res.status(500).json({
            status: 0,
            message: error.message || 'Failed to fetch collection dashboard'
        });
    }
};

const dailyCollectionService = require('../services/dailyCollectionService');

function dailyAssignedFilter(scope) {
    return scope.roleCode === 'collection_manager' ? null : scope.assignedTo;
}

const getDailyCollections = async (req, res) => {
    try {
        const scope = await resolveCollectionScope(req, { skipManagerTeam: true });
        const data = await dailyCollectionService.getDailyCollections({
            period: req.query.period || 'today',
            fromDate: req.query.from || req.query.startDate,
            toDate: req.query.to || req.query.endDate,
            assignedTo: dailyAssignedFilter(scope),
            page: req.query.page,
            limit: req.query.limit,
            includeSummary: req.query.includeSummary,
            summaryPeriod: req.query.summaryPeriod || req.query.period || 'today',
        });
        res.json({ status: 1, message: 'Daily collections fetched', data });
    } catch (error) {
        console.error('Get daily collections error:', error);
        res.status(error.statusCode || 500).json({
            status: 0,
            message: error.message || 'Failed to fetch daily collections',
        });
    }
};

const getDailyCollectionCustomerHistory = async (req, res) => {
    try {
        const scope = await resolveCollectionScope(req, { skipManagerTeam: true });
        const data = await dailyCollectionService.getCustomerPaymentHistory(
            req.params.userId,
            { assignedTo: dailyAssignedFilter(scope) }
        );
        res.json({ status: 1, message: 'Customer payment history', data });
    } catch (error) {
        console.error('Customer payment history error:', error);
        res.status(error.statusCode || 500).json({
            status: 0,
            message: error.message || 'Failed to fetch customer payment history',
        });
    }
};

const getDailyCollectionSummary = async (req, res) => {
    try {
        const scope = await resolveCollectionScope(req, { skipManagerTeam: true });
        const data = await dailyCollectionService.getCollectionSummary({
            period: req.query.period || 'last_30_days',
            fromDate: req.query.from || req.query.startDate,
            toDate: req.query.to || req.query.endDate,
            assignedTo: dailyAssignedFilter(scope),
        });
        res.json({ status: 1, message: 'Collection summary', data });
    } catch (error) {
        console.error('Daily collection summary error:', error);
        res.status(error.statusCode || 500).json({
            status: 0,
            message: error.message || 'Failed to fetch collection summary',
        });
    }
};

const exportDailyCollections = async (req, res) => {
    try {
        const scope = await resolveCollectionScope(req, { skipManagerTeam: true });
        const result = await dailyCollectionService.exportDailyCollections({
            period: req.query.period || 'today',
            fromDate: req.query.from || req.query.startDate,
            toDate: req.query.to || req.query.endDate,
            assignedTo: dailyAssignedFilter(scope),
            format: req.query.format || 'csv',
        });
        res.setHeader('Content-Type', result.contentType);
        res.setHeader('Content-Disposition', `attachment; filename="${result.fileName}"`);
        res.send(result.body);
    } catch (error) {
        console.error('Export daily collections error:', error);
        res.status(error.statusCode || 500).json({
            status: 0,
            message: error.message || 'Failed to export daily collections',
        });
    }
};

// ==========================================
// PROMISE TO PAY (PTP)
// ==========================================

const recordPTP = async (req, res) => {
    try {
        const { loanApplicationId, userId, promiseDate, promiseAmount, remarks } = req.body;

        if (!loanApplicationId || !promiseDate || !promiseAmount) {
            return res.status(400).json({
                status: 0,
                message: 'Loan Application ID, promise date, and promise amount are required'
            });
        }

        const result = await collectionService.recordPTP({
            loanApplicationId,
            userId,
            adminId: req.admin?.id,
            promiseDate,
            promiseAmount,
            remarks
        });

        if (req.admin?.id) await clearCache(String(req.admin.id));
        await clearCache('admin_shared');

        res.status(201).json({
            status: 1,
            message: 'Promise to Pay recorded successfully',
            data: result
        });
    } catch (error) {
        console.error('Record PTP error:', error);
        res.status(500).json({ status: 0, message: error.message || 'Failed to record PTP' });
    }
};

const getPTPs = async (req, res) => {
    try {
        const { loanApplicationId, userId, status, dueToday, rollup, page, limit } = req.query;
        const scope = await resolveCollectionScope(req);
        const filters = {
            loanApplicationId,
            userId,
            status,
            assignedTo: scope.assignedTo,
            dueToday: dueToday === 'true' || dueToday === '1',
            rollup: rollup === 'none' ? 'none' : 'latest_pending_per_loan',
            page,
            limit,
        };
        const [result, summary] = await Promise.all([
            collectionService.getPTPs(filters),
            collectionService.getPTPSummary(filters),
        ]);
        res.json({ status: 1, message: 'PTPs fetched successfully', data: result, summary });
    } catch (error) {
        console.error('Get PTPs error:', error);
        res.status(500).json({ status: 0, message: error.message || 'Failed to fetch PTPs' });
    }
};

const updatePTPStatus = async (req, res) => {
    try {
        const { id } = req.params;
        const { status, remarks } = req.body;

        if (!status) {
            return res.status(400).json({ status: 0, message: 'Status is required' });
        }

        const result = await collectionService.updatePTPStatus(id, status, remarks, req.admin?.id);
        if (req.admin?.id) await clearCache(String(req.admin.id));
        await clearCache('admin_shared');
        res.json({ status: 1, message: 'PTP status updated successfully', data: result });
    } catch (error) {
        console.error('Update PTP status error:', error);
        res.status(500).json({ status: 0, message: error.message || 'Failed to update PTP status' });
    }
};

// ==========================================
// SETTLEMENTS (MAKER-CHECKER)
// ==========================================

const requestSettlement = async (req, res) => {
    try {
        const roleCode = await resolveAdminRoleCode(req.admin?.id, req.admin?.role);
        if (!isSettlementMaker(roleCode)) {
            return res.status(403).json({
                status: 0,
                message: 'You do not have permission to request settlements',
            });
        }

        const { loanApplicationId, userId, originalDue, proposedAmount, reason } = req.body;

        if (!loanApplicationId || !originalDue || !proposedAmount || !reason) {
            return res.status(400).json({
                status: 0,
                message: 'Loan Application ID, original due, proposed amount, and reason are required'
            });
        }

        const result = await collectionService.requestSettlement({
            loanApplicationId,
            userId,
            adminId: req.admin?.id,
            originalDue,
            proposedAmount,
            reason
        });

        await clearCache('admin_shared');

        res.status(201).json({
            status: 1,
            message: 'Settlement request created successfully',
            data: result
        });
    } catch (error) {
        console.error('Request settlement error:', error);
        res.status(500).json({ status: 0, message: error.message || 'Failed to request settlement' });
    }
};

const getSettlements = async (req, res) => {
    try {
        const { status, loanApplicationId } = req.query;
        let query = `SELECT sr.*, a1.full_name as requested_by_name, a2.full_name as approved_by_name,
            up.full_name AS borrower_name, la.lead_id, la.loan_account_number
            FROM tbl_settlement_requests sr
            LEFT JOIN tbl_admins a1 ON sr.requested_by_admin = a1.id
            LEFT JOIN tbl_admins a2 ON sr.approved_by_admin = a2.id
            LEFT JOIN tbl_loan_applications la ON sr.loan_application_id = la.id
            LEFT JOIN tbl_user_profiles up ON sr.user_id = up.user_id
            WHERE 1=1`;
        const params = [];

        if (status) { query += ' AND sr.status = ?'; params.push(status); }
        if (loanApplicationId) { query += ' AND sr.loan_application_id = ?'; params.push(loanApplicationId); }
        query += ' ORDER BY sr.created_at DESC';

        const db = require('../../../config/database');
        const settlements = await db.queryAll(query, params);
        res.json({ status: 1, message: 'Settlements fetched', data: settlements });
    } catch (error) {
        console.error('Get settlements error:', error);
        res.status(500).json({ status: 0, message: error.message || 'Failed to fetch settlements' });
    }
};

const actionSettlement = async (req, res) => {
    try {
        const roleCode = await resolveAdminRoleCode(req.admin?.id, req.admin?.role);
        if (!isSettlementChecker(roleCode)) {
            return res.status(403).json({
                status: 0,
                message: 'Only Operations Manager or Super Admin can approve or reject settlements',
            });
        }

        const { id } = req.params;
        const { action, remarks } = req.body;

        if (!['approved', 'rejected'].includes(action)) {
            return res.status(400).json({ status: 0, message: 'Action must be approved or rejected' });
        }

        const result = await collectionService.approveSettlement(
            id,
            req.admin?.id,
            remarks,
            action,
            roleCode
        );
        await clearCache('admin_shared');
        res.json({ status: 1, message: `Settlement ${action} successfully`, data: result });
    } catch (error) {
        console.error('Settlement action error:', error);
        res.status(500).json({ status: 0, message: error.message || 'Failed to process settlement' });
    }
};

const recordSettlementPayment = async (req, res) => {
    try {
        const roleCode = await resolveAdminRoleCode(req.admin?.id, req.admin?.role);
        if (!isSettlementMaker(roleCode)) {
            return res.status(403).json({
                status: 0,
                message: 'You do not have permission to record settlement payments',
            });
        }

        const { id } = req.params;
        const { amountPaid, paymentMode } = req.body;

        if (!amountPaid || !paymentMode) {
            return res.status(400).json({ status: 0, message: 'Amount paid and payment mode are required' });
        }

        const result = await collectionService.recordSettlementPayment(id, {
            amountPaid: parseFloat(amountPaid),
            paymentMode,
            adminId: req.admin?.id
        });

        await clearCache('admin_shared');

        res.json({ status: 1, message: 'Settlement payment recorded and loan closed', data: result });
    } catch (error) {
        console.error('Record settlement payment error:', error);
        res.status(500).json({ status: 0, message: error.message || 'Failed to record settlement payment' });
    }
};

// ==========================================
// BUCKET ALLOCATION
// ==========================================

const getBuckets = async (req, res) => {
    try {
        const buckets = await collectionService.listCollectionBuckets();
        res.json({ status: 1, message: 'Buckets fetched', data: buckets });
    } catch (error) {
        console.error('Get buckets error:', error);
        res.status(500).json({ status: 0, message: error.message || 'Failed to fetch buckets' });
    }
};

const getCollectionAgents = async (req, res) => {
    try {
        const scope = await resolveCollectionScope(req);
        if (!canAllocateCollectors(scope.roleCode)) {
            return res.status(403).json({ status: 0, message: 'Only a collection manager can assign collectors' });
        }
        const managerId = scope.roleCode === 'collection_manager' ? scope.adminId : null;
        const executiveIds = scope.roleCode === 'collection_manager' ? scope.assignedTo : null;
        const [agents, eligibleAdmins, buckets] = await Promise.all([
            collectionService.listCollectionAgents({ executiveIds }),
            collectionService.listEligibleCollectionAdmins({ managerId }),
            collectionService.listCollectionBuckets(),
        ]);
        res.json({
            status: 1,
            message: 'Collection agents fetched',
            data: { agents, eligibleAdmins, buckets },
        });
    } catch (error) {
        console.error('Get collection agents error:', error);
        res.status(500).json({ status: 0, message: error.message || 'Failed to fetch agents' });
    }
};

const upsertCollectionAgent = async (req, res) => {
    try {
        const scope = await resolveCollectionScope(req);
        if (!canAllocateCollectors(scope.roleCode)) {
            return res.status(403).json({ status: 0, message: 'Only a collection manager can assign collectors' });
        }
        const result = await collectionService.upsertCollectionAgent({
            adminId: req.body?.adminId,
            bucketId: req.body?.bucketId,
            dailyWorkloadLimit: req.body?.dailyWorkloadLimit,
            isActive: req.body?.isActive,
            managerId: scope.roleCode === 'collection_manager' ? scope.adminId : null,
        });
        await clearCache('admin_shared');
        res.json({ status: 1, message: 'Agent mapping saved', data: result });
    } catch (error) {
        console.error('Upsert collection agent error:', error);
        res.status(400).json({ status: 0, message: error.message || 'Failed to save agent' });
    }
};

const allocateAgents = async (req, res) => {
    try {
        const scope = await resolveCollectionScope(req);
        if (!canAllocateCollectors(scope.roleCode)) {
            return res.status(403).json({ status: 0, message: 'Only a collection manager can assign collectors' });
        }
        const result = await collectionService.allocateAgentsToBuckets({
            executiveIds: scope.roleCode === 'collection_manager' ? scope.assignedTo : null,
        });
        await clearCache('admin_shared');
        res.json({ status: 1, message: 'Agent allocation completed', data: result });
    } catch (error) {
        console.error('Allocate agents error:', error);
        res.status(500).json({ status: 0, message: error.message || 'Failed to allocate agents' });
    }
};

const getTeamOverview = async (req, res) => {
    try {
        const scope = await resolveCollectionScope(req);
        if (scope.roleCode !== 'super_admin' && scope.roleCode !== 'org_admin' && scope.roleCode !== 'collection_manager') {
            return res.status(403).json({ status: 0, message: 'Only a collection manager can view the team' });
        }
        const team = await collectionService.getTeamOverview({
            managerId: scope.roleCode === 'collection_manager' ? scope.adminId : null,
        });
        res.json({ status: 1, message: 'Team fetched', data: team || [] });
    } catch (error) {
        console.error('Get collection team error:', error);
        res.status(500).json({ status: 0, message: error.message || 'Failed to fetch team' });
    }
};

const getTodayWork = async (req, res) => {
    try {
        const scope = await resolveCollectionScope(req);
        const data = await collectionService.getTodayWorkQueue({ assignedTo: scope.assignedTo });
        res.json({ status: 1, message: 'Today work fetched', data });
    } catch (error) {
        console.error('Get today work error:', error);
        res.status(500).json({ status: 0, message: error.message || 'Failed to fetch today work' });
    }
};

const exportCollectorProductivity = async (req, res) => {
    try {
        const result = await collectionService.exportCollectorProductivityMIS({
            startDate: req.query.startDate,
            endDate: req.query.endDate,
            format: req.query.format,
        });
        res.setHeader('Content-Type', result.contentType);
        res.setHeader('Content-Disposition', `attachment; filename="${result.fileName}"`);
        return res.send(result.body);
    } catch (error) {
        console.error('Export collector productivity error:', error);
        res.status(500).json({ status: 0, message: error.message || 'Failed to export productivity MIS' });
    }
};

/**
 * Search for loans eligible for settlement
 */
const searchLoans = async (req, res) => {
    try {
        const { query } = req.query;
        // Allow empty query to fetch default overdue loans
        const result = await collectionService.searchLoansForSettlement(query || '');
        res.json({
            status: 1,
            message: 'Loans fetched successfully',
            data: result
        });
    } catch (error) {
        console.error('Search loans error:', error);
        res.status(500).json({ status: 0, message: error.message || 'Failed to search loans' });
    }
};

/**
 * Get settlement details for a loan
 */
const getSettlementDetails = async (req, res) => {
    try {
        const { loanApplicationId } = req.params;
        if (!loanApplicationId) {
            return res.status(400).json({ status: 0, message: 'Loan Application ID is required' });
        }

        const result = await collectionService.getLoanSettlementDetails(parseInt(loanApplicationId));
        res.json({
            status: 1,
            message: 'Settlement details fetched successfully',
            data: result
        });
    } catch (error) {
        console.error('Get settlement details error:', error);
        res.status(500).json({ status: 0, message: error.message || 'Failed to fetch settlement details' });
    }
};

/**
 * Trigger Bureau Report Export (Manual)
 */
const exportBureauReport = async (req, res) => {
    try {
        const { month, year } = req.body;
        const now = new Date();
        
        const reportMonth = month ? parseInt(month) : (now.getMonth() + 1);
        const reportYear = year ? parseInt(year) : now.getFullYear();

        const result = await bureauReportingService.generateMonthlyExport({
            month: reportMonth,
            year: reportYear,
            adminId: req.admin?.id
        });

        res.json({
            status: 1,
            message: 'Bureau report export triggered successfully',
            data: result
        });
    } catch (error) {
        console.error('Export bureau report error:', error);
        res.status(500).json({
            status: 0,
            message: error.message || 'Failed to export bureau report'
        });
    }
};

/**
 * Get Bureau Export History
 */
const getBureauExportHistory = async (req, res) => {
    try {
        const result = await bureauReportingService.getExportHistory();
        res.json({
            status: 1,
            message: 'Bureau export history fetched successfully',
            data: result
        });
    } catch (error) {
        console.error('Get bureau export history error:', error);
        res.status(500).json({
            status: 0,
            message: error.message || 'Failed to fetch export history'
        });
    }
};

/**
 * Download Pending Collection MIS (CSV / XLSX) — loan-level, due-date filtered
 */
const exportPendingCollectionMIS = async (req, res) => {
    try {
        const roleCode = await resolveAdminRoleCode(req.admin?.id, req.admin?.role);
        if (!canDownloadPendingCollectionMis(roleCode)) {
            return res.status(403).json({
                status: 0,
                message: 'Your role cannot download the Pending Collection MIS report',
            });
        }

        const { startDate, endDate, format, status, search, asOfToday, columns, report } = req.query;
        const result = await collectionService.exportPendingCollectionMIS({
            startDate: startDate || undefined,
            endDate: endDate || undefined,
            format: format || 'csv',
            status: status || 'all',
            search: search || undefined,
            asOfToday: asOfToday || undefined,
            columns: columns || undefined,
            report: report || undefined,
        });

        res.setHeader('Content-Type', result.contentType);
        res.setHeader('Content-Disposition', `attachment; filename="${result.fileName}"`);
        res.setHeader('X-Row-Count', String(result.rowCount));
        return res.send(result.body);
    } catch (error) {
        console.error('Export pending collection MIS error:', error);
        res.status(500).json({
            status: 0,
            message: error.message || 'Failed to export pending collection MIS',
        });
    }
};

const getCollectionPunchPrefill = async (req, res) => {
    try {
        const roleCode = await resolveAdminRoleCode(req.user.id, req.user.role_code || req.user.role);
        if (!isCollectionPunchMaker(roleCode)) {
            return res.status(403).json({ status: 0, message: 'Permission denied' });
        }
        const data = await collectionPunchService.getPrefill(
            parseInt(req.params.applicationId, 10),
            req.query.asOfDate || undefined,
            { adminId: req.user.id }
        );
        res.json({ status: 1, message: 'Prefill loaded', data });
    } catch (error) {
        res.status(400).json({ status: 0, message: error.message || 'Failed to load collection prefill' });
    }
};

const submitCollectionPunch = async (req, res) => {
    try {
        const roleCode = await resolveAdminRoleCode(req.user.id, req.user.role_code || req.user.role);
        if (!isCollectionPunchMaker(roleCode)) {
            return res.status(403).json({ status: 0, message: 'Permission denied' });
        }
        const {
            loanApplicationId,
            repaymentId,
            referenceNo,
            paymentMode,
            collectedAmount,
            collectionDate,
            collectionType,
            proofUrl,
            settlementRequestId,
            remarks,
        } = req.body;
        const data = await collectionPunchService.submitPunch({
            loanApplicationId: parseInt(loanApplicationId, 10),
            repaymentId: parseInt(repaymentId, 10),
            referenceNo,
            paymentMode,
            collectedAmount,
            collectionDate,
            collectionType,
            proofUrl,
            settlementRequestId: settlementRequestId ? parseInt(settlementRequestId, 10) : null,
            remarks,
            adminId: req.user.id,
        });
        await clearCache('analytics_shared').catch(() => {});
        collectionApprovalSummaryService.notifyApprovalsChanged();
        res.json({ status: 1, message: 'Collection submitted for approval', data });
    } catch (error) {
        res.status(400).json({ status: 0, message: error.message || 'Failed to submit collection punch' });
    }
};

const updateCollectionPunch = async (req, res) => {
    try {
        const roleCode = await resolveAdminRoleCode(req.user.id, req.user.role_code || req.user.role);
        if (!isCollectionPunchMaker(roleCode)) {
            return res.status(403).json({ status: 0, message: 'Permission denied' });
        }
        const {
            referenceNo,
            paymentMode,
            collectedAmount,
            collectionDate,
            collectionType,
            proofUrl,
            remarks,
        } = req.body;
        const data = await collectionPunchService.updatePunch(parseInt(req.params.id, 10), req.user.id, {
            referenceNo,
            paymentMode,
            collectedAmount,
            collectionDate,
            collectionType,
            proofUrl,
            remarks,
        });
        await clearCache('analytics_shared').catch(() => {});
        collectionApprovalSummaryService.notifyApprovalsChanged();
        res.json({ status: 1, message: 'Collection punch updated', data });
    } catch (error) {
        res.status(400).json({ status: 0, message: error.message || 'Failed to update collection punch' });
    }
};

const getPendingCollectionPunches = async (req, res) => {
    try {
        const roleCode = await resolveAdminRoleCode(req.user.id, req.user.role_code || req.user.role);
        if (!isCollectionPunchChecker(roleCode) && !isCollectionPunchMaker(roleCode)) {
            return res.status(403).json({ status: 0, message: 'Permission denied' });
        }
        const data = await collectionPunchService.listPending(req.query);
        res.json({ status: 1, message: 'Pending collection punches', data });
    } catch (error) {
        res.status(500).json({ status: 0, message: error.message || 'Failed to fetch pending punches' });
    }
};

const getApprovalSummary = async (req, res) => {
    try {
        const roleCode = await resolveAdminRoleCode(req.user.id, req.user.role_code || req.user.role);
        if (!isCollectionPunchChecker(roleCode)) {
            return res.status(403).json({ status: 0, message: 'Permission denied' });
        }
        const data = await collectionApprovalSummaryService.getApprovalSummary({
            force: Boolean(req.query._t),
        });
        res.json({ status: 1, message: 'Payments awaiting approval', data });
    } catch (error) {
        res.status(500).json({ status: 0, message: error.message || 'Failed to load approvals' });
    }
};

const upsertCollectionTarget = async (req, res) => {
    try {
        const roleCode = await resolveAdminRoleCode(req.user.id, req.user.role_code || req.user.role);
        if (!['super_admin', 'org_admin', 'operations_manager', 'collection_manager'].includes(roleCode)) {
            return res.status(403).json({ status: 0, message: 'Permission denied' });
        }
        const collectionTargetsService = require('../services/collectionTargetsService');
        const data = await collectionTargetsService.upsertTarget({
            adminId: parseInt(req.body.adminId, 10),
            periodType: req.body.periodType,
            periodStart: req.body.periodStart,
            periodEnd: req.body.periodEnd,
            targetAmount: req.body.targetAmount,
            targetVisits: req.body.targetVisits,
            createdBy: req.user.id,
        });
        res.json({ status: 1, message: 'Target saved', data });
    } catch (error) {
        res.status(400).json({ status: 0, message: error.message || 'Failed to save target' });
    }
};

const listCollectionTargets = async (req, res) => {
    try {
        const collectionTargetsService = require('../services/collectionTargetsService');
        const targets = await collectionTargetsService.listTargets({
            adminId: req.query.adminId ? parseInt(req.query.adminId, 10) : null,
            periodType: req.query.periodType || null,
            asOf: req.query.asOf || null,
        });
        const withProgress = [];
        for (const t of targets || []) {
            const progress = await collectionTargetsService.getTargetProgress({
                adminId: t.admin_id,
                periodStart: t.period_start,
                periodEnd: t.period_end,
            });
            withProgress.push({ ...t, progress });
        }
        res.json({ status: 1, message: 'Targets', data: withProgress });
    } catch (error) {
        res.status(500).json({ status: 0, message: error.message || 'Failed to list targets' });
    }
};

const getCustomerRisk = async (req, res) => {
    try {
        const collectionRiskService = require('../services/collectionRiskService');
        const refresh = String(req.query.refresh || '') === '1';
        const loanApplicationId = parseInt(req.params.loanApplicationId, 10);
        const data = refresh
            ? await collectionRiskService.computeLoanRisk(loanApplicationId)
            : await collectionRiskService.getLoanRisk(loanApplicationId);
        res.json({ status: 1, message: 'Customer risk', data });
    } catch (error) {
        res.status(400).json({ status: 0, message: error.message || 'Failed to load risk' });
    }
};

const approveCollectionPunch = async (req, res) => {
    try {
        const roleCode = await resolveAdminRoleCode(req.user.id, req.user.role_code || req.user.role);
        if (!isCollectionPunchChecker(roleCode)) {
            return res.status(403).json({ status: 0, message: 'Only checker roles can approve collection punches' });
        }
        const data = await collectionPunchService.approvePunch(parseInt(req.params.id, 10), req.user.id, {
            roleCode,
            isElevatedChecker: isCollectionPunchElevatedChecker(roleCode),
        });
        await clearCache('analytics_shared').catch(() => {});
        collectionApprovalSummaryService.notifyApprovalsChanged();
        res.json({ status: 1, message: 'Collection approved', data });
    } catch (error) {
        res.status(400).json({ status: 0, message: error.message || 'Failed to approve collection punch' });
    }
};

const rejectCollectionPunch = async (req, res) => {
    try {
        const roleCode = await resolveAdminRoleCode(req.user.id, req.user.role_code || req.user.role);
        if (!isCollectionPunchChecker(roleCode)) {
            return res.status(403).json({ status: 0, message: 'Only checker roles can reject collection punches' });
        }
        const data = await collectionPunchService.rejectPunch(
            parseInt(req.params.id, 10),
            req.user.id,
            req.body?.reason
        );
        await clearCache('analytics_shared').catch(() => {});
        collectionApprovalSummaryService.notifyApprovalsChanged();
        res.json({ status: 1, message: 'Collection rejected', data });
    } catch (error) {
        res.status(400).json({ status: 0, message: error.message || 'Failed to reject collection punch' });
    }
};

module.exports = {
    getLegalNoticeEligibleLoans,
    createLegalNoticeBatch,
    listLegalNoticeBatches,
    getLegalNoticeBatch,
    downloadLegalNoticePdf,
    sendLegalNoticeBatch,
    getOverdueRepayments,
    getPenaltyDetails,
    applyDailyPenalties,
    getBorrowerContact,
    addCollectionRemark,
    getCollectionRemarks,
    updateFollowUpStatus,
    generateOverdueReport,
    getCollectionDashboard,
    getDailyCollections,
    getDailyCollectionCustomerHistory,
    getDailyCollectionSummary,
    exportDailyCollections,
    exportPendingCollectionMIS,
    recordPTP,
    getPTPs,
    updatePTPStatus,
    requestSettlement,
    getSettlements,
    actionSettlement,
    recordSettlementPayment,
    getBuckets,
    getCollectionAgents,
    upsertCollectionAgent,
    allocateAgents,
    getTeamOverview,
    getTodayWork,
    exportCollectorProductivity,
    searchLoans,
    getSettlementDetails,
    exportBureauReport,
    getBureauExportHistory,
    getCollectionPunchPrefill,
    submitCollectionPunch,
    updateCollectionPunch,
    getPendingCollectionPunches,
    getApprovalSummary,
    approveCollectionPunch,
    rejectCollectionPunch,
    upsertCollectionTarget,
    listCollectionTargets,
    getCustomerRisk,
};
