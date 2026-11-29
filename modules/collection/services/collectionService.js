/**
 * Collection Service
 * Handles overdue loan management, penalty calculation, and collection activities
 */

const db = require('../../../config/database');
const moment = require('moment');
const ledgerService = require('../../../services/finance/ledgerService');
const eventService = require('../../../services/audit/eventService');
const { getDbTimestamp, getDbDate } = require('../../../utils/common/helpers');
const { clearCache } = require('../../../middleware/cacheMiddleware');

// ==========================================
// CONSTANTS
// ==========================================
const TABLES = require('../../../config/tables');
const { PENAL_INTEREST_RATE } = require('../../../config/constants');
const { publicLoanRef } = require('../../../utils/identity/customerIdentity');
const {
    collectAlternateNumbers,
    resolvePendingCollectionFinalStatus,
} = require('../utils/pendingCollectionMis');
const { collectionAssignSql } = require('../utils/collectionScope');
const { planBucketAllocation } = require('../utils/collectionAllocation');
const {
    computeEarlySettlementTillToday,
    computeBalanceAfterPartPayments,
} = require('../../admin/services/account-360/earlySettlementUtils');

// Penal interest rate imported from config/constants.js

// ==========================================
// COLLECTION SERVICE
// ==========================================

class CollectionService {
    constructor() {
        this.tablesEnsured = false;
    }

    // ==========================================
    // PENALTY CALCULATION
    // ==========================================

    /**
     * Calculate penalty amount for a given repayment
     * @param {number} overdueAmount - The amount that is overdue
     * @param {number} daysOverdue - Number of days past due date
     * @returns {number} Penalty amount
     */
    calculatePenalty(overdueAmount, daysOverdue) {
        if (daysOverdue <= 0) return 0;
        // 2% daily penal interest
        const penalty = overdueAmount * PENAL_INTEREST_RATE * daysOverdue;
        return Math.round(penalty * 1000) / 1000; // Round to 3 decimal places
    }

    /**
     * Flat-loan balance for each loan: part payments reduce the unpaid contract,
     * and the late fee is 2% per day of the balance that was still unpaid that day.
     */
    async balancesForLoans(loanIds) {
        const ids = [...new Set((loanIds || []).map((id) => Number(id)).filter((id) => id > 0))];
        const byLoan = new Map();
        if (!ids.length) return byLoan;

        const placeholders = ids.map(() => '?').join(',');
        const emis = await db.queryAll(
            `SELECT id, loan_application_id, amount, due_date, status, penalty_component
             FROM ${TABLES.REPAYMENTS}
             WHERE loan_application_id IN (${placeholders})
               AND status IN ('pending', 'under_review')`,
            ids
        );
        let payments = [];
        try {
            payments = await db.queryAll(
                `SELECT loan_application_id, amount, payment_date, allocated_amount
                 FROM tbl_part_payments
                 WHERE loan_application_id IN (${placeholders})
                   AND status IN ('recorded', 'allocated')`,
                ids
            );
        } catch (err) {
            payments = [];
        }

        const emisByLoan = new Map();
        const paysByLoan = new Map();
        for (const emi of emis || []) {
            const key = Number(emi.loan_application_id);
            if (!emisByLoan.has(key)) emisByLoan.set(key, []);
            emisByLoan.get(key).push(emi);
        }
        for (const payment of payments || []) {
            const key = Number(payment.loan_application_id);
            if (!paysByLoan.has(key)) paysByLoan.set(key, []);
            paysByLoan.get(key).push(payment);
        }
        for (const id of ids) {
            byLoan.set(id, computeBalanceAfterPartPayments({
                repayments: emisByLoan.get(id) || [],
                partPayments: paysByLoan.get(id) || [],
            }));
        }
        return byLoan;
    }

    /**
     * Get all overdue repayments with penalty calculations
     * @param {Object} filters - Optional filters (userId, minDaysOverdue, etc.)
     * @returns {Array} List of overdue repayments with calculated penalties
     */
    async getOverdueRepayments(filters = {}) {
        const {
            userId,
            loanApplicationId,
            minDaysOverdue = 0,
            page = 1,
            limit = 50,
            startDate,
            endDate,
        } = filters;

        // Ensure numeric values
        const pageNum = parseInt(page) || 1;
        const limitNum = parseInt(limit) || 50;
        const minDays =
            minDaysOverdue !== undefined && minDaysOverdue !== ''
                ? parseInt(minDaysOverdue, 10)
                : 0;
        const minDaysNum = Number.isNaN(minDays) ? 0 : minDays;

        const params = [];
        const hasSearch = filters.search && String(filters.search).trim().length >= 2;
        // Due today / pre-due buckets define their own window; a leftover period range must not narrow them
        const isDueWindowBucket = filters.dpdBucket === 'due-today' || filters.dpdBucket === 'pre-due-3';
        const hasDateRange = !isDueWindowBucket && Boolean(startDate || endDate);

        // Align with dashboard: pending + past due (unless bucket / search / date range overrides)
        let whereClause = hasSearch || hasDateRange
            ? `r.status = 'pending'`
            : `r.status = 'pending' AND r.due_date < CURDATE()`;

        // DPD / collection workflow buckets (replace base overdue rule when set)
        if (filters.dpdBucket) {
            switch (filters.dpdBucket) {
                case 'due-today':
                    whereClause = `r.status = 'pending' AND r.due_date = CURDATE()`;
                    break;
                case 'pre-due-3':
                    whereClause = `r.status = 'pending' AND r.due_date >= CURDATE() AND r.due_date <= DATE_ADD(CURDATE(), INTERVAL 3 DAY)`;
                    break;
                case 'soft-1-7':
                    whereClause = `r.status = 'pending' AND r.due_date < CURDATE()`;
                    whereClause += ` AND r.due_date BETWEEN DATE_SUB(CURDATE(), INTERVAL 7 DAY) AND DATE_SUB(CURDATE(), INTERVAL 1 DAY)`;
                    break;
                case 'hard-8-15':
                    whereClause = `r.status = 'pending' AND r.due_date < CURDATE()`;
                    whereClause += ` AND r.due_date BETWEEN DATE_SUB(CURDATE(), INTERVAL 15 DAY) AND DATE_SUB(CURDATE(), INTERVAL 8 DAY)`;
                    break;
                case 'visit-10-plus':
                    whereClause = `r.status = 'pending' AND r.due_date < CURDATE()`;
                    whereClause += ` AND r.due_date <= DATE_SUB(CURDATE(), INTERVAL 10 DAY)`;
                    break;
            }
        }

        if (userId) {
            whereClause += ' AND r.user_id = ?';
            params.push(parseInt(userId));
        }

        if (loanApplicationId) {
            whereClause += ' AND r.loan_application_id = ?';
            params.push(parseInt(loanApplicationId, 10));
        }

        if (filters.search && String(filters.search).trim().length >= 2) {
            const q = `%${String(filters.search).trim()}%`;
            const digits = String(filters.search).replace(/\D/g, '');
            const searchParts = [
                'la.lead_id LIKE ?',
                'la.loan_account_number LIKE ?',
                'u.mobile LIKE ?',
                'up.mobile LIKE ?',
                'up.full_name LIKE ?',
                'CAST(la.id AS CHAR) LIKE ?',
            ];
            params.push(q, q, q, q, q, q);
            if (digits.length >= 10) {
                searchParts.push(
                    `RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(u.mobile, up.mobile, ''), '+', ''), '-', ''), ' ', ''), 10) = ?`
                );
                params.push(digits.slice(-10));
            }
            whereClause += ` AND (${searchParts.join(' OR ')})`;
        }

        if (hasDateRange && startDate) {
            whereClause += ' AND r.due_date >= ?';
            params.push(startDate);
        }

        if (hasDateRange && endDate) {
            whereClause += ' AND r.due_date <= ?';
            params.push(endDate);
        }

        if (!filters.dpdBucket && !hasSearch && !hasDateRange && minDaysNum > 0) {
            whereClause += ` AND r.due_date <= DATE_SUB(CURDATE(), INTERVAL ? DAY)`;
            params.push(minDaysNum);
        }

        // Match UI badge rule: visit flag OR due at least 10 days ago (sargable on due_date)
        if (filters.visitRequired) {
            whereClause += ` AND (
                r.due_date <= DATE_SUB(CURDATE(), INTERVAL 10 DAY)
                OR EXISTS (
                    SELECT 1 FROM ${TABLES.COLLECTION_FOLLOWUPS} cf
                    WHERE cf.loan_application_id = r.loan_application_id
                      AND cf.is_visit_required = 1
                )
            )`;
        }

        const assignFilter = collectionAssignSql('la.collection_assigned_to', filters.assignedTo);
        whereClause += assignFilter.sql;
        params.push(...assignFilter.params);

        const offset = (pageNum - 1) * limitNum;
        const loanLevel = Boolean(filters.loanLevel);

        const baseJoins = `
            INNER JOIN ${TABLES.LOAN_APPLICATIONS} la ON r.loan_application_id = la.id
            LEFT JOIN ${TABLES.USERS} u ON r.user_id = u.id
            LEFT JOIN ${TABLES.USER_PROFILES} up ON r.user_id = up.user_id
            LEFT JOIN ${TABLES.ADMINS} assignee ON assignee.id = la.collection_assigned_to
            LEFT JOIN ${TABLES.ADMINS} cm ON cm.id = la.credit_assigned_to`;

        const query = loanLevel
            ? `
            SELECT
                MIN(r.id) as repayment_id,
                r.loan_application_id,
                la.user_id,
                COUNT(r.id) as emi_count,
                SUM(r.amount) as principal_due,
                MIN(r.due_date) as due_date,
                SUM(COALESCE(r.penalty_component, 0)) as existing_penalty,
                'pending' as status,
                MAX(DATEDIFF(CURDATE(), r.due_date)) as days_overdue,
                la.lead_id,
                la.loan_account_number,
                la.principal_amount,
                la.total_payable,
                la.assigned_to,
                la.collection_assigned_to,
                la.credit_assigned_to,
                assignee.full_name AS assigned_agent_name,
                cm.full_name AS credit_manager_name,
                up.full_name,
                COALESCE(u.mobile, up.mobile) as mobile,
                COALESCE(u.email, up.personal_email) AS email
            FROM ${TABLES.REPAYMENTS} r
            ${baseJoins}
            WHERE ${whereClause}
            GROUP BY
                r.loan_application_id, la.user_id, la.lead_id, la.loan_account_number,
                la.principal_amount, la.total_payable, la.assigned_to, la.collection_assigned_to, la.credit_assigned_to,
                assignee.full_name, cm.full_name,
                up.full_name, u.mobile, up.mobile, u.email, up.personal_email
            ORDER BY due_date ASC
            LIMIT ${limitNum} OFFSET ${offset}
            `
            : `
            SELECT 
                r.id as repayment_id,
                r.loan_application_id,
                r.user_id,
                r.emi_number,
                r.amount as principal_due,
                r.due_date,
                r.penalty_component as existing_penalty,
                r.status,
                DATEDIFF(CURDATE(), r.due_date) as days_overdue,
                la.lead_id,
                la.loan_account_number,
                la.principal_amount,
                la.total_payable,
                la.assigned_to,
                la.collection_assigned_to,
                la.credit_assigned_to,
                assignee.full_name AS assigned_agent_name,
                cm.full_name AS credit_manager_name,
                up.full_name,
                COALESCE(u.mobile, up.mobile) as mobile,
                COALESCE(u.email, up.personal_email) AS email
            FROM ${TABLES.REPAYMENTS} r
            ${baseJoins}
            WHERE ${whereClause}
            ORDER BY r.due_date ASC
            LIMIT ${limitNum} OFFSET ${offset}
        `;
        let countJoins = `INNER JOIN ${TABLES.LOAN_APPLICATIONS} la ON r.loan_application_id = la.id`;
        if (hasSearch) {
            countJoins += `
            LEFT JOIN ${TABLES.USERS} u ON r.user_id = u.id
            LEFT JOIN ${TABLES.USER_PROFILES} up ON r.user_id = up.user_id`;
        }

        const countQuery = loanLevel
            ? `
            SELECT COUNT(DISTINCT r.loan_application_id) as total
            FROM ${TABLES.REPAYMENTS} r
            ${countJoins}
            WHERE ${whereClause}
            `
            : `
            SELECT COUNT(DISTINCT r.id) as total
            FROM ${TABLES.REPAYMENTS} r
            ${countJoins}
            WHERE ${whereClause}
            `;
        const [repayments, countRows] = await Promise.all([
            db.queryAll(query, params),
            db.queryAll(countQuery, params),
        ]);
        const loanIds = [...new Set((repayments || []).map((rep) => Number(rep.loan_application_id)).filter((id) => id > 0))];
        const followupByLoan = new Map();
        if (loanIds.length) {
            const placeholders = loanIds.map(() => '?').join(',');
            const followups = await db.queryAll(
                `SELECT loan_application_id,
                    MAX(is_visit_required) AS is_visit_required,
                    MAX(follow_up_status) AS follow_up_status,
                    MAX(next_follow_up_date) AS next_follow_up_date
                 FROM ${TABLES.COLLECTION_FOLLOWUPS}
                 WHERE loan_application_id IN (${placeholders})
                 GROUP BY loan_application_id`,
                loanIds
            );
            for (const row of followups || []) {
                followupByLoan.set(Number(row.loan_application_id), row);
            }
        }
        for (const rep of repayments || []) {
            const cf = followupByLoan.get(Number(rep.loan_application_id));
            rep.stored_visit_required = cf ? Number(cf.is_visit_required) : 0;
            rep.followup_status = cf?.follow_up_status || null;
            rep.next_follow_up_date = cf?.next_follow_up_date || null;
        }
        const balances = await this.balancesForLoans(loanIds);

        // Calculate real-time penalties for each repayment in memory (no DB calls here)
        const result = repayments.map((rep) => {
            const daysOverdue = rep.days_overdue || 0;
            const isPreDue = daysOverdue < 0;
            const loanBalance = balances.get(Number(rep.loan_application_id));
            const todayKey = moment().format('YYYY-MM-DD');
            const dueSlices = (loanBalance?.emis || []).filter((emi) => emi.dueDate < todayKey);
            const slice = !loanLevel && loanBalance
                ? (loanBalance.emis || []).find((emi) => Number(emi.id) === Number(rep.repayment_id))
                : null;
            const loanFigure = dueSlices.length
                ? {
                    contractDue: Math.round(dueSlices.reduce((sum, emi) => sum + emi.contractDue, 0) * 100) / 100,
                    unpaidBeforeFine: Math.round(dueSlices.reduce((sum, emi) => sum + emi.unpaidBeforeFine, 0) * 100) / 100,
                    lateCharge: Math.round(dueSlices.reduce((sum, emi) => sum + emi.lateCharge, 0) * 100) / 100,
                    payable: Math.round(dueSlices.reduce((sum, emi) => sum + emi.payable, 0) * 100) / 100,
                    steps: loanBalance?.steps || [],
                }
                : null;
            const figure = loanLevel ? loanFigure : slice;
            const calculatedPenalty = figure
                ? figure.lateCharge
                : (isPreDue ? 0 : this.calculatePenalty(rep.principal_due, daysOverdue));
            const contractDue = parseFloat(rep.principal_due);
            const partPaid = figure
                ? Math.round((figure.contractDue - figure.unpaidBeforeFine) * 100) / 100
                : (loanBalance?.partPaid || 0);
            const unpaidBeforeFine = figure ? figure.unpaidBeforeFine : contractDue;
            const totalDue = figure ? figure.payable : contractDue + calculatedPenalty;

            // Compute visit requirement in memory for display
            const isVisitRequired = rep.stored_visit_required === 1 || daysOverdue >= 10;

            return {
                ...rep,
                application_number: publicLoanRef(rep),
                applicationNumber: publicLoanRef(rep),
                days_overdue: daysOverdue,
                days_until_due: isPreDue ? Math.abs(daysOverdue) : 0,
                collection_stage: isPreDue ? 'pre_due' : daysOverdue === 0 ? 'due_today' : 'overdue',
                contractDue,
                partPaid,
                partPaidOn: loanBalance?.partPaidOn || null,
                unpaidBeforeFine,
                penaltySteps: figure?.steps || loanBalance?.steps || [],
                fineNote: loanBalance?.fineNote || '2% per day on the unpaid balance',
                principal_due: partPaid > 0 ? unpaidBeforeFine : contractDue,
                calculated_penalty: calculatedPenalty,
                total_due_with_penalty: totalDue,
                is_visit_required: isVisitRequired,
                penalty_rate: `${PENAL_INTEREST_RATE * 100}% per day`,
                contact_number: rep.mobile,
                borrower_name: rep.full_name || 'Unknown',
                assigned_agent_name: rep.assigned_agent_name || '',
                credit_manager_name: rep.credit_manager_name || '',
                loan_level: loanLevel,
            };
        });

        const total = countRows?.[0]?.total || 0;

        const totalPrincipalDue = result.reduce((sum, r) => sum + parseFloat(r.principal_due), 0);
        const totalPenaltyDue = result.reduce((sum, r) => sum + r.calculated_penalty, 0);

        return {
            repayments: result,
            pagination: {
                page: pageNum,
                limit: limitNum,
                total,
                totalPages: Math.ceil(total / limitNum)
            },
            summary: {
                totalOverdue: total,
                totalPrincipalDue,
                totalPenaltyDue,
                totalDue: totalPrincipalDue + totalPenaltyDue
            }
        };
    }

    /**
     * Apply daily penalties to all overdue repayments
     * This should be run by a daily cron job
     * @returns {Object} Summary of penalties applied
     */
    async applyDailyPenalties() {
        const today = getDbDate();
        let applied = 0;
        let failed = 0;
        const errors = [];
        const BATCH_SIZE = 100;
        const dateStamp = moment().format('YYYYMMDD');

        const overdueRepayments = await db.queryAll(`
            SELECT 
                id,
                loan_application_id,
                user_id,
                emi_number,
                amount,
                due_date,
                penalty_component,
                DATEDIFF(CURDATE(), due_date) as days_overdue
            FROM ${TABLES.REPAYMENTS}
            WHERE status = 'pending' 
            AND due_date < CURDATE()
        `);

        const computed = [];
        for (const rep of overdueRepayments) {
            const daysOverdue = rep.days_overdue || 0;
            if (daysOverdue <= 0) continue;

            const totalPenalty = this.calculatePenalty(rep.amount, daysOverdue);
            const penaltyIncrease = totalPenalty - parseFloat(rep.penalty_component || 0);
            computed.push({ ...rep, totalPenalty, penaltyIncrease });
        }

        for (let i = 0; i < computed.length; i += BATCH_SIZE) {
            const chunk = computed.slice(i, i + BATCH_SIZE);
            try {
                const caseSql = chunk.map(() => 'WHEN ? THEN ?').join(' ');
                const caseParams = chunk.flatMap((r) => [r.id, r.totalPenalty]);
                const ids = chunk.map((r) => r.id);
                await db.query(
                    `UPDATE ${TABLES.REPAYMENTS}
                     SET penalty_component = CASE id ${caseSql} END,
                         updated_at = ?
                     WHERE id IN (${ids.map(() => '?').join(',')})`,
                    [...caseParams, getDbTimestamp(), ...ids]
                );
                applied += chunk.length;
            } catch (err) {
                failed += chunk.length;
                chunk.forEach((r) => errors.push({ repaymentId: r.id, error: err.message }));
            }
        }

        const ledgerRows = computed.filter((r) => r.penaltyIncrease > 0);
        for (const rep of ledgerRows) {
            try {
                await ledgerService.postBalancedEntry({
                    transactionId: `PENAL-ACC-${rep.id}-${dateStamp}`,
                    loanId: rep.loan_application_id,
                    userId: rep.user_id,
                    entryType: 'PENALTY_ACCRUAL',
                    postings: [
                        { accountName: 'Interest_Receivable', accountType: 'asset', debit: rep.penaltyIncrease, description: `Penalty Accrual EMI #${rep.emi_number}` },
                        { accountName: 'Interest_Income', accountType: 'revenue', credit: rep.penaltyIncrease, description: `Interest/Penalty Revenue EMI #${rep.emi_number}` }
                    ]
                });

                await eventService.recordEvent({
                    eventType: 'PENALTY_ACCRUED',
                    targetTable: TABLES.REPAYMENTS,
                    targetId: rep.id,
                    userId: rep.user_id,
                    payload: {
                        repaymentId: rep.id,
                        overdueAmount: rep.amount,
                        daysOverdue: rep.days_overdue,
                        penaltyIncrease: rep.penaltyIncrease,
                        newTotalPenalty: rep.totalPenalty
                    }
                });
            } catch (err) {
                errors.push({ repaymentId: rep.id, error: `ledger/event: ${err.message}` });
            }
        }

        console.log(`[PENALTY CRON] Applied: ${applied}, Failed: ${failed}`);

        return {
            date: today,
            applied,
            failed,
            errors,
            penaltyRate: `${PENAL_INTEREST_RATE * 100}% per day`
        };
    }

    /**
     * Get penalty details for a specific repayment
     * @param {number} repaymentId 
     * @returns {Object} Penalty breakdown
     */
    async getPenaltyDetails(repaymentId) {
        const rep = await db.query(`
            SELECT 
                r.*,
                DATEDIFF(CURDATE(), r.due_date) as days_overdue,
                la.lead_id,
                la.loan_account_number,
                la.principal_amount
            FROM ${TABLES.REPAYMENTS} r
            JOIN ${TABLES.LOAN_APPLICATIONS} la ON r.loan_application_id = la.id
            WHERE r.id = ?
        `, [repaymentId]);

        if (!rep) {
            throw new Error('Repayment not found');
        }

        const rawDays = Number(rep.days_overdue) || 0;
        const daysOverdue = Math.max(0, rawDays);
        const daysUntilDue = rawDays < 0 ? Math.abs(rawDays) : 0;
        const balance = await this.balancesForLoans([rep.loan_application_id]);
        const loanBalance = balance.get(Number(rep.loan_application_id));
        const slice = (loanBalance?.emis || []).find((emi) => Number(emi.id) === Number(rep.id));
        const calculatedPenalty = slice
            ? slice.lateCharge
            : (daysOverdue > 0 ? this.calculatePenalty(rep.amount, daysOverdue) : 0);
        const contractDue = parseFloat(rep.amount);
        const partPaid = slice
            ? Math.round((slice.contractDue - slice.unpaidBeforeFine) * 100) / 100
            : 0;
        const unpaidBeforeFine = slice ? slice.unpaidBeforeFine : contractDue;
        const totalDue = slice ? slice.payable : contractDue + calculatedPenalty;

        return {
            repaymentId: rep.id,
            applicationNumber: publicLoanRef(rep),
            leadId: rep.lead_id || null,
            loanAccountNumber: rep.loan_account_number || null,
            dueDate: rep.due_date,
            principalAmount: partPaid > 0 ? unpaidBeforeFine : contractDue,
            contractDue,
            partPaid,
            partPaidOn: loanBalance?.partPaidOn || null,
            unpaidBeforeFine,
            penaltySteps: slice?.steps || [],
            fineNote: loanBalance?.fineNote || '2% per day on the unpaid balance',
            daysOverdue,
            daysUntilDue,
            collectionStage: rawDays < 0 ? 'pre_due' : rawDays === 0 ? 'due_today' : 'overdue',
            penaltyRate: `${PENAL_INTEREST_RATE * 100}% per day on the unpaid balance`,
            dailyPenalty: daysOverdue > 0 ? this.calculatePenalty(unpaidBeforeFine, 1) : 0,
            totalPenalty: calculatedPenalty,
            storedPenalty: parseFloat(rep.penalty_component || 0),
            totalDue,
            status: rep.status,
            days_overdue: daysOverdue,
            isOverdue: daysOverdue > 0
        };
    }

    // ==========================================
    // COLLECTION REMARKS/FOLLOW-UPS
    // ==========================================

    /**
     * Add a collection remark for a loan
     * @param {Object} remarkData 
     * @returns {Object} Created remark
     */
    async addCollectionRemark(remarkData) {
        const {
            loanApplicationId,
            userId,
            adminId,
            remark,
            remarkType,
            nextFollowUpDate,
            promiseAmount,
            createPtp = false,
        } = remarkData;

        // First, ensure the table exists (create if not)
        await this.ensureCollectionTablesExist();

        const type = remarkType || 'general';
        const result = await db.insert(TABLES.COLLECTION_REMARKS, {
            loan_application_id: loanApplicationId,
            admin_id: adminId,
            remark_type: type,
            remarks: remark,
            created_at: getDbTimestamp()
        });

        if (nextFollowUpDate || type === 'promise_to_pay' || type === 'visit' || type === 'no_answer') {
            await this.syncFollowUpForLoan(loanApplicationId, {
                status: type === 'promise_to_pay' ? 'promise_to_pay' : 'pending',
                adminId,
                remarkLine: remark,
                nextFollowUpDate: nextFollowUpDate || null,
            });
        }

        if (type === 'visit') {
            await this.syncVisitRequirement(loanApplicationId, true);
        }

        let ptp = null;
        const shouldCreatePtp = createPtp || type === 'promise_to_pay';
        if (shouldCreatePtp && promiseAmount && nextFollowUpDate) {
            ptp = await this.recordPTP({
                loanApplicationId,
                userId,
                adminId,
                promiseDate: nextFollowUpDate,
                promiseAmount: parseFloat(promiseAmount),
                remarks: remark,
            });
        }

        return {
            id: result.insertId,
            ...remarkData,
            ptp,
            createdAt: new Date()
        };
    }

    /**
     * Get collection remarks for a loan
     * @param {number} loanApplicationId 
     * @returns {Array} List of remarks
     */
    async getCollectionRemarks(loanApplicationId) {
        await this.ensureCollectionTablesExist();

        const remarks = await db.queryAll(`
            SELECT 
                cr.*,
                a.full_name as admin_name
            FROM ${TABLES.COLLECTION_REMARKS} cr
            LEFT JOIN ${TABLES.ADMINS} a ON cr.admin_id = a.id
            WHERE cr.loan_application_id = ?
            ORDER BY cr.created_at DESC
        `, [loanApplicationId]);

        return remarks;
    }

    _mapFollowUpStatus(status) {
        const map = {
            promise_to_pay: 'pending',
            pending: 'pending',
            completed: 'completed',
            kept: 'completed',
            cancelled: 'cancelled',
            broken: 'cancelled',
            failed: 'cancelled'
        };
        return map[String(status || '').toLowerCase()] || 'pending';
    }

    /**
     * Update tbl_collection_followups using columns that exist in production schema.
     * @param {Function|null} execFn - connection.execute or null to use db.query
     */
    async syncFollowUpForLoan(loanApplicationId, { status = 'pending', adminId = null, remarkLine = '', nextFollowUpDate = null }, execFn = null) {
        await this.ensureCollectionTablesExist();
        const mappedStatus = this._mapFollowUpStatus(status);
        const remarkSuffix = remarkLine ? ` | ${remarkLine}` : '';
        const run = execFn
            ? (sql, params) => execFn(sql, params)
            : (sql, params) => db.query(sql, params);

        const existing = await db.select(TABLES.COLLECTION_FOLLOWUPS, 'id', 'loan_application_id = ?', [loanApplicationId]);

        if (existing) {
            await run(
                `UPDATE ${TABLES.COLLECTION_FOLLOWUPS} SET
                  follow_up_status = ?,
                  admin_id = COALESCE(?, admin_id),
                  remarks = CONCAT(COALESCE(remarks, ''), ?),
                  next_follow_up_date = COALESCE(?, next_follow_up_date),
                  updated_at = NOW()
                 WHERE loan_application_id = ?`,
                [mappedStatus, adminId, remarkSuffix, nextFollowUpDate, loanApplicationId]
            );
            return { updated: true, loanApplicationId };
        }

        if (!adminId) {
            return { updated: false, loanApplicationId };
        }

        await run(
            `INSERT INTO ${TABLES.COLLECTION_FOLLOWUPS}
             (loan_application_id, admin_id, follow_up_type, follow_up_status, remarks, next_follow_up_date, created_at)
             VALUES (?, ?, 'call', ?, ?, ?, NOW())`,
            [loanApplicationId, adminId, mappedStatus, remarkLine || null, nextFollowUpDate]
        );
        return { created: true, loanApplicationId };
    }

    /**
     * Update follow-up status for a loan
     * @param {Object} followUpData 
     * @returns {Object} Updated follow-up
     */
    async updateFollowUpStatus(followUpData) {
        const { loanApplicationId, status, nextFollowUpDate, adminId, notes } = followUpData;
        return this.syncFollowUpForLoan(loanApplicationId, {
            status,
            adminId,
            remarkLine: notes || '',
            nextFollowUpDate
        });
    }

    /**
     * Get borrower contact information for collection
     * @param {number} userId 
     * @returns {Object} Contact details
     */
    async getBorrowerContact(userId) {
        const results = await Promise.allSettled([
            db.select(TABLES.USERS, 'id, mobile, email', 'id = ?', [userId]),
            db.select(
                TABLES.USER_PROFILES,
                'full_name, mobile, personal_email, current_address, address, city, state, pincode, company_name',
                'user_id = ?',
                [userId]
            ),
            db.select(
                TABLES.EKYC_VERIFICATIONS,
                'aadhaar_name, aadhaar_address',
                'user_id = ? ORDER BY id DESC LIMIT 1',
                [userId]
            ),
            db.select(
                TABLES.LOAN_APPLICATIONS,
                'lead_id, loan_account_number',
                'user_id = ? ORDER BY id DESC LIMIT 1',
                [userId]
            ),
            db.queryAll(
                `SELECT reference_name, reference_mobile, reference_type, relationship, reference_email
                 FROM ${TABLES.REFERENCE_DETAILS}
                 WHERE user_id = ?
                    OR loan_application_id IN (
                      SELECT id FROM ${TABLES.LOAN_APPLICATIONS} WHERE user_id = ?
                    )
                 ORDER BY created_at DESC
                 LIMIT 5`,
                [userId, userId]
            )
        ]);

        const user = results[0].status === 'fulfilled' ? results[0].value : null;
        const profile = results[1].status === 'fulfilled' ? results[1].value : null;
        const kyc = results[2].status === 'fulfilled' ? results[2].value : null;
        const latestApplication = results[3].status === 'fulfilled' ? results[3].value : null;
        const references = results[4].status === 'fulfilled' ? results[4].value : [];

        if (!user) {
            throw new Error('User not found');
        }

        let aadhaarAddress = null;
        if (kyc?.aadhaar_address) {
            try {
                aadhaarAddress = typeof kyc.aadhaar_address === 'string'
                    ? JSON.parse(kyc.aadhaar_address)
                    : kyc.aadhaar_address;
            } catch (_) {
                aadhaarAddress = null;
            }
        }

        const primaryMobile =
            user.mobile ||
            profile?.mobile ||
            references?.find((r) => r.reference_mobile)?.reference_mobile ||
            null;

        return {
            userId: user.id,
            applicationNumber: publicLoanRef(latestApplication),
            leadId: latestApplication?.lead_id || null,
            loanAccountNumber: latestApplication?.loan_account_number || null,
            primaryMobile,
            email: user.email || profile?.personal_email || null,
            fullName: profile?.full_name || kyc?.aadhaar_name || null,
            alternatePhone:
                references?.find((r) => r.reference_mobile && r.reference_mobile !== primaryMobile)
                    ?.reference_mobile || null,
            currentAddress:
                profile?.current_address ||
                profile?.address ||
                aadhaarAddress?.address ||
                null,
            permanentAddress: profile?.address || profile?.current_address || null,
            city: profile?.city || aadhaarAddress?.district_or_city || null,
            state: profile?.state || aadhaarAddress?.state || null,
            pincode: profile?.pincode || aadhaarAddress?.pincode || null,
            employerName: profile?.company_name || null,
            officeAddress: null,
            references: (references || [])
                .filter((ref) => ref.reference_name || ref.reference_mobile)
                .map((ref) => ({
                    name: ref.reference_name || 'N/A',
                    mobile: ref.reference_mobile || null,
                    relation: ref.relationship || ref.reference_type || 'reference',
                    email: ref.reference_email || null
                }))
        };
    }

    // ==========================================
    // REPORTS
    // ==========================================

    /**
     * Generate overdue report summary
     * @param {Object} filters 
     * @returns {Object} Report data
     */
    async generateOverdueReport(filters = {}) {
        const { startDate, endDate, assignedTo = null } = filters;

        let dateFilter = '';
        const params = [];
        const assign = collectionAssignSql('la.collection_assigned_to', assignedTo);
        const assignJoin = assign.sql
            ? ` INNER JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = r.loan_application_id`
            : '';

        if (startDate) {
            dateFilter += ' AND r.due_date >= ?';
            params.push(startDate);
        }
        if (endDate) {
            dateFilter += ' AND r.due_date <= ?';
            params.push(endDate);
        }
        params.push(...assign.params);

        // Consolidated query using WITH ROLLUP for single-pass aggregation
        const query = `
            SELECT 
                CASE 
                    WHEN DATEDIFF(CURDATE(), r.due_date) BETWEEN 1 AND 7 THEN '1-7 days'
                    WHEN DATEDIFF(CURDATE(), r.due_date) BETWEEN 8 AND 15 THEN '8-15 days'
                    WHEN DATEDIFF(CURDATE(), r.due_date) BETWEEN 16 AND 30 THEN '16-30 days'
                    WHEN DATEDIFF(CURDATE(), r.due_date) BETWEEN 31 AND 60 THEN '31-60 days'
                    WHEN DATEDIFF(CURDATE(), r.due_date) BETWEEN 61 AND 90 THEN '61-90 days'
                    ELSE '90+ days'
                END as bucket,
                COUNT(*) as count,
                SUM(r.amount) as principal_due,
                SUM(COALESCE(r.penalty_component, 0)) as penalty_due,
                COUNT(DISTINCT r.user_id) as unique_borrowers,
                AVG(DATEDIFF(CURDATE(), r.due_date)) as avg_days_overdue,
                MAX(DATEDIFF(CURDATE(), r.due_date)) as max_days_overdue,
                SUM(
                    CASE
                        WHEN DATEDIFF(CURDATE(), r.due_date) > 0
                            THEN r.amount * ${PENAL_INTEREST_RATE} * DATEDIFF(CURDATE(), r.due_date)
                        ELSE 0
                    END
                ) as calculated_penalty
            FROM ${TABLES.REPAYMENTS} r
            ${assignJoin}
            WHERE r.status = 'pending' 
            AND r.due_date < CURDATE()
            ${dateFilter}
            ${assign.sql}
            GROUP BY bucket WITH ROLLUP
        `;

        const results = await db.queryAll(query, params);
        
        // Separate buckets and summary from rollup results
        const bucketRows = results.filter(r => r.bucket !== null);
        const rollupSummary = results.find(r => r.bucket === null);

        // Map buckets to the desired order
        const bucketOrder = ['1-7 days', '8-15 days', '16-30 days', '31-60 days', '61-90 days', '90+ days'];
        const sortedBuckets = bucketRows.sort((a, b) => bucketOrder.indexOf(a.bucket) - bucketOrder.indexOf(b.bucket));

        return {
            reportDate: getDbTimestamp(),
            penaltyRate: `${PENAL_INTEREST_RATE * 100}% per day`,
            summary: {
                totalOverdueAccounts: rollupSummary?.count || 0,
                uniqueBorrowers: rollupSummary?.unique_borrowers || 0,
                totalPrincipalDue: parseFloat(rollupSummary?.principal_due || 0),
                totalPenaltyDue: parseFloat(rollupSummary?.penalty_due || 0),
                totalDue: parseFloat(rollupSummary?.principal_due || 0) + parseFloat(rollupSummary?.penalty_due || 0),
                avgDaysOverdue: Math.round(rollupSummary?.avg_days_overdue || 0),
                maxDaysOverdue: rollupSummary?.max_days_overdue || 0,
                calculatedPenalty: parseFloat(rollupSummary?.calculated_penalty || 0),
            },
            buckets: sortedBuckets.map(b => ({
                bucket: b.bucket,
                count: b.count,
                principalDue: parseFloat(b.principal_due || 0),
                penaltyDue: parseFloat(b.penalty_due || 0),
                totalDue: parseFloat(b.principal_due || 0) + parseFloat(b.penalty_due || 0)
            }))
        };
    }

    /**
     * Slim overdue path for dashboard KPIs — same SQL ROLLUP as generateOverdueReport
     * (summary + buckets only; never hydrates loan rows).
     */
    async getOverdueSummaryBuckets(filters = {}) {
        return this.generateOverdueReport(filters);
    }

    /**
     * Loan-level pending collection MIS rows (one row per loan account).
     * Filters by repayment due_date range.
     */
    async getPendingCollectionMisRows(filters = {}) {
        const statusFilter = String(filters.status || 'all').toLowerCase();
        const asOfToday =
            filters.asOfToday === true ||
            filters.asOfToday === 1 ||
            filters.asOfToday === '1' ||
            filters.asOfToday === 'true';

        let startDate = filters.startDate || moment().startOf('month').format('YYYY-MM-DD');
        let endDate = filters.endDate || moment().endOf('month').format('YYYY-MM-DD');
        // As of today: all pending dues from today forward (not overdue), incl. prepaid accounts in range
        if (asOfToday) {
            startDate = moment().format('YYYY-MM-DD');
            endDate = moment().add(365, 'days').format('YYYY-MM-DD');
        }

        const search = filters.search ? String(filters.search).trim() : '';
        const limit = filters.limit ? Math.min(parseInt(filters.limit, 10) || 0, 5000) : 0;

        const params = [startDate, endDate];
        let searchClause = '';
        if (search.length >= 2) {
            const q = `%${search}%`;
            const digits = search.replace(/\D/g, '');
            const parts = [
                'la.loan_account_number LIKE ?',
                'la.lead_id LIKE ?',
                'u.customer_code LIKE ?',
                'up.full_name LIKE ?',
                'COALESCE(u.mobile, up.mobile) LIKE ?',
                'CAST(la.id AS CHAR) LIKE ?',
            ];
            params.push(q, q, q, q, q, q);
            if (digits.length >= 10) {
                parts.push(
                    `RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(u.mobile, up.mobile, ''), '+', ''), '-', ''), ' ', ''), 10) = ?`
                );
                params.push(digits.slice(-10));
            }
            searchClause = ` AND (${parts.join(' OR ')})`;
        }

        let havingStatus = '';
        if (statusFilter === 'due_today' && !asOfToday) {
            havingStatus = ' HAVING payment_status = \'Due Today\'';
        } else if (asOfToday || statusFilter === 'due_not_overdue') {
            // Today + upcoming (+ partial); never overdue — includes prepaid/partial of today
            havingStatus =
                " HAVING payment_status IN ('Due Today', 'Upcoming', 'Partial')";
        } else if (statusFilter === 'overdue') {
            havingStatus = ' HAVING payment_status = \'Overdue\'';
        } else if (statusFilter === 'upcoming') {
            havingStatus = ' HAVING payment_status = \'Upcoming\'';
        } else if (statusFilter === 'partial') {
            havingStatus = ' HAVING payment_status = \'Partial\'';
        } else if (statusFilter === 'due_today') {
            havingStatus = ' HAVING payment_status = \'Due Today\'';
        }

        // Strict not-overdue: loan must not have any other pending EMI already past due
        const noOverdueClause =
            asOfToday || statusFilter === 'due_not_overdue' || statusFilter === 'due_today'
                ? ` AND NOT EXISTS (
                      SELECT 1 FROM ${TABLES.REPAYMENTS} ox
                      WHERE ox.loan_application_id = la.id
                        AND ox.status = 'pending'
                        AND ox.due_date < CURDATE()
                    )`
                : '';

        const limitClause = limit > 0 ? ` LIMIT ${limit}` : '';

        const rows = await db.queryAll(
            `
            SELECT
                la.user_id,
                u.customer_code AS customer_id,
                la.loan_account_number,
                la.lead_id,
                up.full_name AS customer_name,
                up.current_address,
                up.address,
                up.city,
                up.state,
                up.pincode,
                COALESCE(up.personal_email, u.email) AS customer_email,
                up.office_email AS official_email,
                COALESCE(u.mobile, up.mobile) AS customer_mobile,
                up.alternate_mobile AS alternate_mobile,
                tele.full_name AS collection_caller_name,
                cm.full_name AS credit_manager_assign,
                la.approved_amount AS loan_amount,
                COALESCE(la.principal_amount, la.approved_amount, 0) AS principal_amount,
                COALESCE(la.applied_interest_rate_daily, 0) AS applied_daily_rate,
                COALESCE(
                    la.applied_interest_rate_daily,
                    la.interest_rate_per_day,
                    la.approved_interest_rate,
                    0
                ) AS loan_roi,
                DATE_FORMAT(la.disbursed_at, '%Y-%m-%d') AS loan_disbursed_date,
                la.disbursed_at AS disbursed_at_raw,
                la.application_status AS application_status,
                DATE_FORMAT(MIN(r.due_date), '%Y-%m-%d') AS repayment_due_date,
                DATE_FORMAT(CURDATE(), '%Y-%m-%d') AS today_date,
                la.tenure_days AS loan_tenure,
                la.total_repayment_amount AS repayment_amount,
                ROUND(
                    COALESCE(pp.part_pay_total, 0) + COALESCE(paid.paid_total, 0),
                    2
                ) AS total_collection,
                ROUND(COALESCE(pp.part_pay_total, 0), 2) AS part_pay_total,
                ROUND(COALESCE(pp_today.prepaid_today, 0), 2) AS prepaid_today,
                ROUND(COALESCE(paid.paid_with_penalty, 0), 2) AS paid_with_penalty,
                ROUND(COALESCE(pen.total_penalty, 0), 2) AS total_penalty,
                ROUND(SUM(
                    r.amount + GREATEST(
                        COALESCE(r.penalty_component, 0),
                        CASE
                            WHEN DATEDIFF(CURDATE(), r.due_date) > 0
                                THEN r.amount * ${PENAL_INTEREST_RATE} * DATEDIFF(CURDATE(), r.due_date)
                            ELSE 0
                        END
                    )
                ), 2) AS pending_amount,
                MAX(CASE WHEN r.due_date < CURDATE() THEN DATEDIFF(CURDATE(), r.due_date) ELSE 0 END) AS max_dpd,
                COALESCE(pp.part_pay_count, 0) AS part_pay_count,
                CASE
                    WHEN SUM(CASE WHEN r.due_date < CURDATE() THEN 1 ELSE 0 END) > 0 THEN 'Overdue'
                    WHEN SUM(CASE WHEN r.due_date = CURDATE() THEN 1 ELSE 0 END) > 0 THEN 'Due Today'
                    WHEN COALESCE(pp.part_pay_count, 0) > 0 THEN 'Partial'
                    ELSE 'Upcoming'
                END AS payment_status,
                la.id AS loan_application_id
            FROM ${TABLES.REPAYMENTS} r
            INNER JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = r.loan_application_id
            INNER JOIN ${TABLES.USERS} u ON u.id = la.user_id
            LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = la.user_id
            LEFT JOIN ${TABLES.ADMINS} tele ON tele.id = la.assigned_to
            LEFT JOIN ${TABLES.ADMINS} cm ON cm.id = la.credit_assigned_to
            LEFT JOIN (
                SELECT
                    loan_application_id,
                    COUNT(*) AS part_pay_count,
                    COALESCE(SUM(amount), 0) AS part_pay_total
                FROM tbl_part_payments
                WHERE status IN ('recorded', 'allocated')
                GROUP BY loan_application_id
            ) pp ON pp.loan_application_id = la.id
            LEFT JOIN (
                SELECT
                    loan_application_id,
                    COALESCE(SUM(amount), 0) AS prepaid_today
                FROM tbl_part_payments
                WHERE status IN ('recorded', 'allocated')
                  AND payment_date = CURDATE()
                GROUP BY loan_application_id
            ) pp_today ON pp_today.loan_application_id = la.id
            LEFT JOIN (
                SELECT
                    loan_application_id,
                    COALESCE(SUM(amount), 0) AS paid_total,
                    COALESCE(SUM(amount + COALESCE(penalty_component, 0)), 0) AS paid_with_penalty
                FROM ${TABLES.REPAYMENTS}
                WHERE status = 'paid'
                GROUP BY loan_application_id
            ) paid ON paid.loan_application_id = la.id
            LEFT JOIN (
                SELECT
                    loan_application_id,
                    COALESCE(SUM(COALESCE(penalty_component, 0)), 0) AS total_penalty
                FROM ${TABLES.REPAYMENTS}
                GROUP BY loan_application_id
            ) pen ON pen.loan_application_id = la.id
            WHERE r.status = 'pending'
              AND la.application_status IN ('disbursed', 'defaulted')
              AND r.due_date >= ?
              AND r.due_date <= ?
              ${noOverdueClause}
              ${searchClause}
            GROUP BY
                la.id, la.user_id, u.customer_code, la.loan_account_number, la.lead_id,
                up.full_name, up.current_address, up.address, up.city, up.state, up.pincode,
                up.personal_email, u.email, up.office_email,
                u.mobile, up.mobile, up.alternate_mobile,
                tele.full_name, cm.full_name, la.approved_amount, la.principal_amount, la.disbursed_at,
                la.application_status, la.applied_interest_rate_daily, la.interest_rate_per_day, la.approved_interest_rate,
                la.tenure_days, la.total_repayment_amount,
                pp.part_pay_count, pp.part_pay_total, pp_today.prepaid_today,
                paid.paid_total, paid.paid_with_penalty, pen.total_penalty
            ${havingStatus}
            ORDER BY repayment_due_date ASC, pending_amount DESC
            ${limitClause}
            `,
            params
        );

        const list = rows || [];
        const userIds = [...new Set(list.map((r) => r.user_id).filter(Boolean))];
        const loanIds = [...new Set(list.map((r) => r.loan_application_id).filter(Boolean))];

        const refsByUser = new Map();
        const refsByLoan = new Map();
        if (userIds.length || loanIds.length) {
            const refParams = [];
            const refParts = [];
            if (userIds.length) {
                refParts.push(`user_id IN (${userIds.map(() => '?').join(',')})`);
                refParams.push(...userIds);
            }
            if (loanIds.length) {
                refParts.push(`loan_application_id IN (${loanIds.map(() => '?').join(',')})`);
                refParams.push(...loanIds);
            }
            const refRows = await db.queryAll(
                `SELECT user_id, loan_application_id, reference_mobile
                 FROM ${TABLES.REFERENCE_DETAILS}
                 WHERE ${refParts.join(' OR ')}`,
                refParams
            );
            for (const ref of refRows || []) {
                if (ref.user_id) {
                    if (!refsByUser.has(ref.user_id)) refsByUser.set(ref.user_id, []);
                    refsByUser.get(ref.user_id).push(ref.reference_mobile);
                }
                if (ref.loan_application_id) {
                    if (!refsByLoan.has(ref.loan_application_id)) refsByLoan.set(ref.loan_application_id, []);
                    refsByLoan.get(ref.loan_application_id).push(ref.reference_mobile);
                }
            }
        }

        return {
            startDate,
            endDate,
            rows: list.map((row) => {
                const referenceMobiles = [
                    ...(refsByUser.get(row.user_id) || []),
                    ...(refsByLoan.get(row.loan_application_id) || []),
                ];
                const phoneNumber = row.customer_mobile || '';
                const alternateNumber = collectAlternateNumbers({
                    primaryMobile: phoneNumber,
                    alternateMobile: row.alternate_mobile,
                    referenceMobiles,
                });
                const partPayCount = Number(row.part_pay_count || 0);
                const maxDpd = Number(row.max_dpd || 0);
                const finalStatus = resolvePendingCollectionFinalStatus({
                    partPayCount,
                    maxDpd,
                });

                const principal = parseFloat(row.loan_amount || row.principal_amount || 0);
                const settlement = computeEarlySettlementTillToday({
                    principal,
                    dailyRatePercent: parseFloat(row.applied_daily_rate || 0),
                    disbursedAt: row.disbursed_at_raw || row.loan_disbursed_date,
                    paidAmount: parseFloat(row.paid_with_penalty || 0),
                    totalPenalty: parseFloat(row.total_penalty || 0),
                    applicationStatus: row.application_status,
                });

                return {
                    customerId: row.customer_id || '',
                    loanAccountNumber: row.loan_account_number || '',
                    leadId: row.lead_id || '',
                    customerName: row.customer_name || '',
                    customerAddress: [
                        row.current_address || row.address,
                        row.city,
                        row.state,
                        row.pincode,
                    ].filter(Boolean).join(', '),
                    customerEmail: row.customer_email || '',
                    officialEmail: row.official_email || '',
                    customerMobile: phoneNumber,
                    phoneNumber,
                    alternateNumber,
                    telecallerAssign: row.collection_caller_name || '',
                    collectionCallerName: row.collection_caller_name || '',
                    creditManagerAssign: row.credit_manager_assign || '',
                    loanAmount: principal,
                    loanRoi: parseFloat(row.loan_roi || 0),
                    appliedDailyRate: parseFloat(row.applied_daily_rate || 0),
                    loanDisbursedDate: row.loan_disbursed_date || '',
                    repaymentDueDate: row.repayment_due_date || '',
                    loanRepayDate: row.repayment_due_date || '',
                    todayDate: row.today_date || moment().format('YYYY-MM-DD'),
                    loanTenure: row.loan_tenure != null ? Number(row.loan_tenure) : '',
                    repaymentAmount: parseFloat(row.repayment_amount || 0),
                    loanRepayAmount: parseFloat(row.repayment_amount || 0),
                    totalCollection: parseFloat(row.total_collection || 0),
                    partPayTotal: parseFloat(row.part_pay_total || 0),
                    prepaidToday: parseFloat(row.prepaid_today || 0),
                    pendingAmount: parseFloat(row.pending_amount || 0),
                    amountPayableAsOfToday: settlement.earlySettlementAmount,
                    paymentStatus: row.payment_status || '',
                    finalStatus,
                    maxDpd,
                    newDpd: maxDpd,
                    applicationNumber: publicLoanRef(row) || '',
                    loanApplicationId: row.loan_application_id,
                    userId: row.user_id,
                };
            }),
        };
    }

    /**
     * Build CSV or XLSX buffer for pending collection MIS.
     */
    async exportPendingCollectionMIS(filters = {}) {
        const XLSX = require('xlsx');
        const columnsMode = String(filters.columns || filters.report || '').toLowerCase();
        const statusLower = String(filters.status || '').toLowerCase();
        const asOfTodayFlag =
            filters.asOfToday === true ||
            filters.asOfToday === 1 ||
            filters.asOfToday === '1' ||
            filters.asOfToday === 'true';
        const slimDueNotOverdue =
            columnsMode === 'due_not_overdue' ||
            statusLower === 'due_not_overdue' ||
            (asOfTodayFlag && columnsMode === 'due_today');

        const exportFilters = slimDueNotOverdue
            ? {
                ...filters,
                // As-of-today = all not-overdue (today + upcoming + partial/prepaid)
                status: asOfTodayFlag ? 'due_not_overdue' : statusLower || 'due_not_overdue',
                asOfToday: asOfTodayFlag,
                columns: columnsMode || 'due_not_overdue',
            }
            : filters;

        const { startDate, endDate, rows } = await this.getPendingCollectionMisRows(exportFilters);
        const format = String(filters.format || 'csv').toLowerCase() === 'xlsx' ? 'xlsx' : 'csv';

        let headers;
        let sheetRows;
        let fileBase;
        let sheetName;

        if (slimDueNotOverdue || asOfTodayFlag) {
            headers = [
                'Customer Name',
                'Customer Address',
                'Customer Details',
                'Phone Number',
                'Alternate Number',
                'Customer Email ID',
                'Loan Account Number',
                'Loan Amount',
                'Loan Repay Amount',
                'Loan Disbursed Date',
                'Repayment Date',
                'Today Date',
                'Total Collection',
                'Prepaid Total',
                'Prepaid Today',
                'Amount Payable as of Today',
                'Payment Status',
                'New DPD',
                'Collection Caller Name',
                'Credit Manager Name',
                'Final Status',
            ];
            sheetRows = rows.map((r) => {
                const details = [r.phoneNumber, r.customerEmail].filter(Boolean).join(' · ');
                return {
                    'Customer Name': r.customerName || '',
                    'Customer Address': r.customerAddress || '',
                    'Customer Details': details,
                    'Phone Number': r.phoneNumber || '',
                    'Alternate Number': r.alternateNumber || '',
                    'Customer Email ID': r.customerEmail || '',
                    'Loan Account Number':
                        r.loanAccountNumber || r.leadId || r.applicationNumber || '',
                    'Loan Amount': r.loanAmount,
                    'Loan Repay Amount': r.loanRepayAmount,
                    'Loan Disbursed Date': r.loanDisbursedDate || '',
                    'Repayment Date': r.repaymentDueDate || r.loanRepayDate || '',
                    'Today Date': r.todayDate || '',
                    'Total Collection': r.totalCollection,
                    'Prepaid Total': r.partPayTotal,
                    'Prepaid Today': r.prepaidToday,
                    'Amount Payable as of Today':
                        r.amountPayableAsOfToday != null
                            ? r.amountPayableAsOfToday
                            : r.pendingAmount,
                    'Payment Status': r.paymentStatus || '',
                    'New DPD': r.newDpd,
                    'Collection Caller Name': r.collectionCallerName || '',
                    'Credit Manager Name': r.creditManagerAssign || '',
                    'Final Status': r.finalStatus || '',
                };
            });
            fileBase = `LMS_Due_Not_Overdue_${moment().format('YYYY-MM-DD')}`;
            sheetName = 'Due Not Overdue';
        } else {
            headers = [
                'Loan Account Number',
                'Customer Name',
                'Customer Address',
                'Phone Number',
                'Alternate Number',
                'Loan Amount',
                'Loan Repay Amount',
                'Total Collection',
                'Loan Disbursed Date',
                'Loan Repay Date',
                'Today Date',
                'New DPD',
                'Customer Email ID',
                'Official Email ID',
                'Collection Caller Name',
                'Credit Manager Name',
                'Final Status',
            ];
            sheetRows = rows.map((r) => ({
                'Loan Account Number': r.loanAccountNumber,
                'Customer Name': r.customerName,
                'Customer Address': r.customerAddress,
                'Phone Number': r.phoneNumber,
                'Alternate Number': r.alternateNumber,
                'Loan Amount': r.loanAmount,
                'Loan Repay Amount': r.loanRepayAmount,
                'Total Collection': r.totalCollection,
                'Loan Disbursed Date': r.loanDisbursedDate,
                'Loan Repay Date': r.loanRepayDate,
                'Today Date': r.todayDate,
                'New DPD': r.newDpd,
                'Customer Email ID': r.customerEmail,
                'Official Email ID': r.officialEmail,
                'Collection Caller Name': r.collectionCallerName,
                'Credit Manager Name': r.creditManagerAssign || '',
                'Final Status': r.finalStatus,
            }));
            fileBase = `Pending_Collection_MIS_${startDate}_${endDate}`;
            sheetName = 'Pending Collection';
        }

        if (format === 'xlsx') {
            const workbook = XLSX.utils.book_new();
            const worksheet = XLSX.utils.json_to_sheet(sheetRows.length ? sheetRows : [{}], {
                header: headers,
            });
            XLSX.utils.book_append_sheet(workbook, worksheet, sheetName);
            const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
            return {
                format: 'xlsx',
                fileName: `${fileBase}.xlsx`,
                contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                body: buffer,
                rowCount: rows.length,
                startDate,
                endDate,
            };
        }

        const escapeCsv = (val) => {
            if (val === null || val === undefined) return '';
            const s = String(val);
            if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
            return s;
        };

        const lines = [headers.join(',')];
        for (const r of sheetRows) {
            lines.push(headers.map((h) => escapeCsv(r[h])).join(','));
        }

        return {
            format: 'csv',
            fileName: `${fileBase}.csv`,
            contentType: 'text/csv',
            body: lines.join('\n'),
            rowCount: rows.length,
            startDate,
            endDate,
        };
    }

    // ==========================================
    // HELPER METHODS
    // ==========================================

    /**
     * Ensure collection-related tables exist
     */
    async ensureCollectionTablesExist() {
        if (this.tablesEnsured) return;
        // Create collection_remarks table if not exists (using authoritative migration schema)
        await db.query(`
            CREATE TABLE IF NOT EXISTS ${TABLES.COLLECTION_REMARKS} (
                id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
                loan_application_id INT UNSIGNED NOT NULL,
                admin_id INT UNSIGNED NOT NULL,
                remark_type ENUM('general', 'promise_to_pay', 'dispute', 'escalation', 'payment_received', 'field_visit') DEFAULT 'general',
                remarks TEXT NOT NULL,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                INDEX idx_loan_app (loan_application_id)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
        `);

        // Create collection_followups table if not exists (using authoritative migration schema)
        await db.query(`
            CREATE TABLE IF NOT EXISTS ${TABLES.COLLECTION_FOLLOWUPS} (
                id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
                loan_application_id INT UNSIGNED NOT NULL,
                admin_id INT UNSIGNED NOT NULL,
                follow_up_type ENUM('call', 'sms', 'email', 'whatsapp', 'field_visit', 'legal_notice') DEFAULT 'call',
                follow_up_status ENUM('pending', 'completed', 'cancelled') DEFAULT 'completed',
                contact_attempts INT DEFAULT 1,
                is_reachable TINYINT(1) DEFAULT 1,
                remarks TEXT DEFAULT NULL,
                is_visit_required TINYINT(1) DEFAULT 0,
                visit_status ENUM('pending', 'scheduled', 'completed', 'cancelled') DEFAULT 'pending',
                next_follow_up_date DATETIME DEFAULT NULL,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                INDEX idx_loan_app (loan_application_id),
                INDEX idx_visit_req (is_visit_required)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
        `);
        this.tablesEnsured = true;
    }

    /**
     * Get collection dashboard stats (enhanced monthly KPIs + workflow alerts).
     * @param {Object} [filters]
     * @param {string} [filters.period]     'week' | 'month' (default) | 'custom'
     * @param {string} [filters.startDate]  YYYY-MM-DD, used when period='custom'
     * @param {string} [filters.endDate]    YYYY-MM-DD, used when period='custom'
     */
    async getCollectionDashboard(filters = {}) {
        const { period = 'month', startDate: customStart, endDate: customEnd, assignedTo = null } = filters;
        const team = collectionAssignSql('la.collection_assigned_to', assignedTo);
        const teamJoin = team.sql
            ? ` INNER JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = r.loan_application_id`
            : '';

        let periodStart, periodEnd;
        if (period === 'week') {
            periodStart = moment().startOf('isoWeek').format('YYYY-MM-DD');
            periodEnd   = moment().endOf('isoWeek').format('YYYY-MM-DD');
        } else if (period === 'custom' && customStart && customEnd) {
            periodStart = customStart;
            periodEnd   = customEnd;
        } else {
            periodStart = moment().startOf('month').format('YYYY-MM-DD');
            periodEnd   = moment().endOf('month').format('YYYY-MM-DD');
        }

        const dashResults = await Promise.allSettled([
            db.queryAll(`
                SELECT COUNT(*) as count, SUM(r.amount) as total
                FROM ${TABLES.REPAYMENTS} r
                ${teamJoin}
                WHERE r.status = 'pending' AND r.due_date = CURDATE()
                ${team.sql}
            `, team.params),
            db.queryAll(`
                SELECT COUNT(*) as count, SUM(r.amount) as total
                FROM ${TABLES.REPAYMENTS} r
                ${teamJoin}
                WHERE r.status = 'pending'
                AND r.due_date > CURDATE()
                AND r.due_date <= DATE_ADD(CURDATE(), INTERVAL 7 DAY)
                ${team.sql}
            `, team.params),
            // Collected in selected period — lightweight ledger SUM/COUNT (no row hydration)
            require('./dailyCollectionService')
              .getCollectionTotals(periodStart, periodEnd, assignedTo)
              .then((c) => [{
                total: c.totalCollectedAmount,
                late_charge_total: 0,
                count: c.successfulTxnCount,
              }])
              .catch(() => [{ total: 0, late_charge_total: 0, count: 0 }]),
            // Due in selected period (all EMIs with due_date in window)
            db.queryAll(`
                SELECT COALESCE(SUM(amount), 0) as total
                FROM ${TABLES.REPAYMENTS}
                WHERE due_date >= ? AND due_date <= ?
            `, [periodStart, periodEnd]),
            // Pending in selected period
            db.queryAll(`
                SELECT COALESCE(SUM(r.amount), 0) as total, COUNT(DISTINCT r.loan_application_id) as accounts
                FROM ${TABLES.REPAYMENTS} r
                ${teamJoin}
                WHERE r.status = 'pending' AND r.due_date >= ? AND r.due_date <= ?
                ${team.sql}
            `, [periodStart, periodEnd, ...team.params]),
            // Overdue within selected period's due dates
            db.queryAll(`
                SELECT COALESCE(SUM(r.amount), 0) as total
                FROM ${TABLES.REPAYMENTS} r
                ${teamJoin}
                WHERE r.status = 'pending' AND r.due_date >= ? AND r.due_date < CURDATE() AND r.due_date <= ?
                ${team.sql}
            `, [periodStart, periodEnd, ...team.params]),
            // Placeholder (legacy part-payment sum removed — included in ledger receipts)
            Promise.resolve([{ total: 0 }]),
            // Portfolio pending — capped to last 2 years to avoid unbounded full-scan
            db.queryAll(`
                SELECT
                    COUNT(DISTINCT loan_application_id) as accounts,
                    COALESCE(SUM(amount), 0) as principal
                FROM ${TABLES.REPAYMENTS}
                WHERE status = 'pending'
                  AND created_at >= DATE_SUB(CURDATE(), INTERVAL 2 YEAR)
            `),
            // PTP due today
            db.queryAll(`
                SELECT COUNT(*) as count
                FROM tbl_collection_ptp
                WHERE ptp_status = 'pending' AND promise_date = CURDATE()
            `).catch(() => [{ count: 0 }]),
            // Settlements pending approval
            db.queryAll(`
                SELECT COUNT(*) as count
                FROM tbl_settlement_requests
                WHERE status = 'pending_approval'
            `).catch(() => [{ count: 0 }]),
            // Visit required
            db.queryAll(`
                SELECT COUNT(DISTINCT loan_application_id) as count
                FROM ${TABLES.COLLECTION_FOLLOWUPS}
                WHERE is_visit_required = 1
            `).catch(() => [{ count: 0 }]),
            // Collection punches pending approval
            db.queryAll(`
                SELECT COUNT(*) as count
                FROM ${TABLES.COLLECTION_PUNCHES}
                WHERE status = 'pending_approval'
            `).catch(() => [{ count: 0 }]),
            // Penalty waivers pending approval
            db.queryAll(`
                SELECT COUNT(*) as count
                FROM ${TABLES.PENALTY_WAIVERS}
                WHERE status = 'pending_approval'
            `).catch(() => [{ count: 0 }]),
            // DPD buckets only (SQL ROLLUP summary — no loan row hydration)
            this.getOverdueSummaryBuckets({ assignedTo }),
            // 30-day trend: pending EMIs that became overdue on each due_date in last 30 days
            db.queryAll(`
                SELECT
                    DATE_FORMAT(due_date, '%Y-%m-%d') as date,
                    COUNT(*) as overdue_count,
                    COALESCE(SUM(amount), 0) as overdue_amount
                FROM ${TABLES.REPAYMENTS}
                WHERE status = 'pending'
                  AND due_date < CURDATE()
                  AND due_date >= DATE_SUB(CURDATE(), INTERVAL 30 DAY)
                GROUP BY DATE(due_date)
                ORDER BY date ASC
            `),
            // Backdated approved punches in period (payment date < recording date)
            db.queryAll(`
                SELECT COUNT(*) AS count,
                       COALESCE(SUM(collected_amount), 0) AS total
                FROM ${TABLES.COLLECTION_PUNCHES}
                WHERE status = 'approved'
                  AND collection_date >= ?
                  AND collection_date <= ?
                  AND (
                    backdate_days > 0
                    OR DATE(collection_date) < DATE(requested_at)
                  )
            `, [periodStart, periodEnd]).catch(() => [{ count: 0, total: 0 }]),
        ]);

        const val = (idx, fallback = [{ count: 0, total: 0, penalty_total: 0 }]) =>
            dashResults[idx]?.status === 'fulfilled' ? dashResults[idx].value : fallback;

        const todayDue = val(0);
        const upcomingDue = val(1);
        const collectedMonth = val(2);
        const dueMonth = val(3);
        const pendingMonth = val(4);
        const overdueMonth = val(5);
        const partPayMonth = val(6);
        const portfolioPending = val(7);
        const ptpToday = val(8);
        const settlementsPending = val(9);
        const visitRequired = val(10);
        const punchesPending = val(11);
        const waiversPending = val(12);
        const overdueReport = dashResults[13]?.status === 'fulfilled' ? dashResults[13].value : { buckets: [], summary: {} };
        const trendRows = val(14, []);
        const backdatedPunches = val(15);

        // Ledger receipts already include part payments / punches / Easebuzz — do not add again.
        const collected = parseFloat(collectedMonth[0]?.total || 0);
        const lateChargesCollected = parseFloat(collectedMonth[0]?.late_charge_total || 0);
        const collectedEmi = collected - lateChargesCollected;
        const overduePrincipal = parseFloat(overdueReport.summary?.totalPrincipalDue || 0);
        const overduePenalty = parseFloat(overdueReport.summary?.calculatedPenalty || 0);
        const recoveryDenom = collectedEmi + overduePrincipal;
        const recoveryRatePct = recoveryDenom > 0
            ? Math.round((collectedEmi / recoveryDenom) * 1000) / 10
            : 0;

        return {
            period,
            periodStart,
            periodEnd,
            todayDue: {
                count: todayDue[0]?.count || 0,
                amount: parseFloat(todayDue[0]?.total || 0)
            },
            overdue: {
                count: overdueReport.summary?.totalOverdueAccounts || 0,
                principal: overduePrincipal,
                penalty: overduePenalty,
                total: overduePrincipal + overduePenalty
            },
            upcoming7Days: {
                count: upcomingDue[0]?.count || 0,
                amount: parseFloat(upcomingDue[0]?.total || 0)
            },
            month: {
                collected,
                lateChargesCollected,
                dueThisMonth: parseFloat(dueMonth[0]?.total || 0),
                pendingThisMonth: parseFloat(pendingMonth[0]?.total || 0),
                overdueThisMonth: parseFloat(overdueMonth[0]?.total || 0),
                partPaymentsCollected: 0,
                collectedCount: Number(collectedMonth[0]?.count || 0),
                pendingAccounts: Number(pendingMonth[0]?.accounts || 0),
            },
            portfolio: {
                totalPendingAccounts: Number(portfolioPending[0]?.accounts || 0),
                totalPendingAmount: parseFloat(portfolioPending[0]?.principal || 0),
                recoveryRatePct,
            },
            workflow: {
                ptpDueToday: Number(ptpToday[0]?.count || 0),
                settlementsPendingApproval: Number(settlementsPending[0]?.count || 0),
                visitRequiredCount: Number(visitRequired[0]?.count || 0),
                punchesPendingApproval: Number(punchesPending[0]?.count || 0),
                waiversPendingApproval: Number(waiversPending[0]?.count || 0),
                backdatedPayments: Number(backdatedPunches[0]?.count || 0),
                backdatedPaymentAmount: parseFloat(backdatedPunches[0]?.total || 0),
            },
            dpdBuckets: (overdueReport.buckets || []).map((b) => ({
                bucket: b.bucket,
                count: b.count,
                totalDue: b.totalDue,
            })),
            trend30Days: (trendRows || []).map((r) => ({
                date: r.date,
                overdueCount: Number(r.overdue_count || 0),
                overdueAmount: parseFloat(r.overdue_amount || 0),
            })),
        };
    }

    /**
     * Mark a repayment as paid and post to ledger
     * @param {number} repaymentId 
     * @param {Object} paymentData { amountPaid, paymentMode, adminId }
     */
    async markRepaymentAsPaid(repaymentId, { amountPaid, paymentMode, adminId }) {
        const rep = await db.query(`SELECT * FROM ${TABLES.REPAYMENTS} WHERE id = ?`, [repaymentId]);
        if (!rep) throw new Error('Repayment not found');

        const penalty = parseFloat(rep.penalty_component || 0);
        const principal = parseFloat(rep.amount || 0);
        const totalDue = principal + penalty;
        const paid = Number(amountPaid);

        if (!Number.isFinite(paid) || paid + 0.01 < totalDue) {
            throw new Error(
                `Cannot mark repayment as paid: amount paid (${paid}) is less than total due (${totalDue}). Use part-payment flow for underpayments.`
            );
        }

        const connection = await db.beginTransaction();
        try {
            // 1. Update Repayment Status
            await connection.execute(
                `UPDATE ${TABLES.REPAYMENTS} SET status = 'paid', paid_at = NOW(), payment_mode = ? WHERE id = ?`,
                [paymentMode, repaymentId]
            );

            // 2. Ledger Posting in the same DB transaction (debit = totalDue so entries balance)
            await ledgerService.postBalancedEntry({
                transactionId: `REPAY-${repaymentId}-${Date.now()}`,
                loanId: rep.loan_application_id,
                userId: rep.user_id,
                entryType: 'REPAYMENT',
                adminId,
                connection,
                postings: [
                    { accountName: 'Cash_At_Bank', accountType: 'asset', debit: totalDue, description: `Repayment received via ${paymentMode}` },
                    { accountName: 'Loan_Receivable', accountType: 'asset', credit: principal, description: 'Principal repayment' },
                    ...(penalty > 0 ? [{ accountName: 'Interest_Receivable', accountType: 'asset', credit: penalty, description: 'Penalty payment' }] : [])
                ]
            });

            await db.commit(connection);

            // Record Event Stream: Repayment Paid
            await eventService.recordEvent({
                eventType: 'REPAYMENT_COLLECTED',
                targetTable: TABLES.REPAYMENTS,
                targetId: repaymentId,
                userId: rep.user_id,
                payload: {
                    repaymentId,
                    amount: amountPaid,
                    penalty,
                    principal,
                    paymentMode
                }
            });

            const loanClosureService = require('../../loan/services/closure/loanClosureService');
            await loanClosureService.tryCloseLoanIfFullyPaid(rep.loan_application_id, {
                remarkLine: 'Auto-closed after collection payment',
            });

            await clearCache('analytics_shared').catch(() => {});

            return { status: true, message: 'Repayment marked as paid and ledger updated' };
        } catch (err) {
            await db.rollback(connection);
            throw err;
        }
    }

    // ==========================================
    // PROMISE TO PAY (PTP)
    // ==========================================

    async recordPTP(ptpData) {
        const { loanApplicationId, userId, adminId, promiseDate, promiseAmount, remarks } = ptpData;
        
        const result = await db.insert('tbl_collection_ptp', {
            loan_application_id: loanApplicationId,
            user_id: userId,
            created_by_admin: adminId,
            promise_date: promiseDate,
            promise_amount: promiseAmount,
            remarks: remarks,
            ptp_status: 'pending'
        });

        // Update followups status
        await this.updateFollowUpStatus({
            loanApplicationId,
            status: 'promise_to_pay',
            nextFollowUpDate: promiseDate,
            adminId,
            notes: `PTP: ${promiseAmount} on ${promiseDate}. ${remarks || ''}`
        });

        return { id: result.insertId, ...ptpData };
    }

    /**
     * Shared WHERE for PTP list + summary (status filter excluded; summary counts every status).
     * rollup 'latest_pending_per_loan' keeps only the newest pending promise per loan; kept/broken history stays.
     */
    _ptpBaseWhere({ loanApplicationId, userId, assignedTo, dueToday, rollup } = {}) {
        let where = 'WHERE 1=1';
        const params = [];

        if (loanApplicationId) {
            where += ' AND p.loan_application_id = ?';
            params.push(loanApplicationId);
        }
        if (userId) {
            where += ' AND p.user_id = ?';
            params.push(userId);
        }
        const assignFilter = collectionAssignSql('la.collection_assigned_to', assignedTo);
        where += assignFilter.sql;
        params.push(...assignFilter.params);
        if (dueToday) {
            where += ' AND p.promise_date = CURDATE() AND p.ptp_status = \'pending\'';
        }
        if (rollup === 'latest_pending_per_loan') {
            where += `
             AND (p.ptp_status <> 'pending' OR NOT EXISTS (
                SELECT 1 FROM tbl_collection_ptp p2
                WHERE p2.loan_application_id = p.loan_application_id
                  AND p2.ptp_status = 'pending'
                  AND (p2.promise_date > p.promise_date OR (p2.promise_date = p.promise_date AND p2.id > p.id))
             ))`;
        }
        return { where, params };
    }

    async getPTPs(filters = {}) {
        const { status } = filters;
        const page = Math.max(1, parseInt(filters.page, 10) || 1);
        const limit = Math.min(100, Math.max(1, parseInt(filters.limit, 10) || 100));
        const offset = (page - 1) * limit;
        const base = this._ptpBaseWhere(filters);
        let query = `
            SELECT
                p.id,
                p.loan_application_id,
                p.user_id,
                p.created_by_admin,
                p.promise_date,
                p.promise_amount,
                p.ptp_status,
                p.remarks,
                p.created_at,
                up.full_name AS borrower_name,
                la.lead_id,
                la.loan_account_number,
                la.assigned_to,
                la.collection_assigned_to,
                assignee.full_name AS assigned_agent_name
            FROM tbl_collection_ptp p
            LEFT JOIN ${TABLES.LOAN_APPLICATIONS} la ON p.loan_application_id = la.id
            LEFT JOIN ${TABLES.USER_PROFILES} up ON p.user_id = up.user_id
            LEFT JOIN ${TABLES.ADMINS} assignee ON assignee.id = la.collection_assigned_to
            ${base.where}
        `;
        const params = [...base.params];

        if (status) {
            query += ' AND p.ptp_status = ?';
            params.push(status);
        }

        query += ` ORDER BY p.promise_date ASC, p.created_at DESC LIMIT ${limit} OFFSET ${offset}`;
        const rows = await db.queryAll(query, params);
        const loanIds = [...new Set((rows || []).map((r) => Number(r.loan_application_id)).filter((id) => id > 0))];
        const nextEmi = new Map();
        if (loanIds.length) {
            const placeholders = loanIds.map(() => '?').join(',');
            const emis = await db.queryAll(
                `SELECT loan_application_id, DATE_FORMAT(MIN(due_date), '%Y-%m-%d') AS next_emi_due_date
                 FROM ${TABLES.REPAYMENTS}
                 WHERE status = 'pending' AND loan_application_id IN (${placeholders})
                 GROUP BY loan_application_id`,
                loanIds
            );
            for (const emi of emis || []) {
                nextEmi.set(Number(emi.loan_application_id), emi.next_emi_due_date);
            }
        }
        return (rows || []).map((r) => ({
            ...r,
            next_emi_due_date: nextEmi.get(Number(r.loan_application_id)) || null,
            application_number: publicLoanRef(r),
        }));
    }

    async getPTPSummary(filters = {}) {
        const { where, params } = this._ptpBaseWhere(filters);
        const [row] = await db.queryAll(
            `SELECT
                COUNT(*) AS total,
                COALESCE(SUM(p.ptp_status = 'pending'), 0) AS pending,
                COALESCE(SUM(p.ptp_status = 'kept'), 0) AS kept,
                COALESCE(SUM(p.ptp_status = 'broken'), 0) AS broken,
                COALESCE(SUM(p.ptp_status = 'pending' AND p.promise_date < CURDATE()), 0) AS pendingPastPromise
             FROM tbl_collection_ptp p
             LEFT JOIN ${TABLES.LOAN_APPLICATIONS} la ON p.loan_application_id = la.id
             ${where}`,
            params
        );
        return {
            total: Number(row?.total || 0),
            pending: Number(row?.pending || 0),
            kept: Number(row?.kept || 0),
            broken: Number(row?.broken || 0),
            pendingPastPromise: Number(row?.pendingPastPromise || 0),
        };
    }

    /**
     * Mark all pending PTPs for a loan as kept (payment collected).
     */
    async resolvePendingPtpsForLoan(loanApplicationId, { reason = 'Auto-resolved via collection punch', connection = null } = {}) {
        if (!loanApplicationId) return { updated: 0 };
        const exec = connection
            ? (sql, params) => connection.execute(sql, params)
            : (sql, params) => db.query(sql, params);

        const result = await exec(
            `UPDATE tbl_collection_ptp
             SET ptp_status = 'kept',
                 remarks = CONCAT(COALESCE(remarks, ''), '\n[System]: ', ?),
                 updated_at = NOW()
             WHERE loan_application_id = ? AND ptp_status = 'pending'`,
            [reason, loanApplicationId]
        );
        const updated = result?.affectedRows ?? result?.[0]?.affectedRows ?? 0;
        if (updated > 0) {
            await this.syncFollowUpForLoan(
                loanApplicationId,
                { status: 'completed', adminId: null, remarkLine: reason },
                connection ? (sql, params) => connection.execute(sql, params) : undefined
            );
        }
        return { updated };
    }

    /**
     * True when verified money received on the loan after the PTP was recorded covers the promise.
     * Repayments and approved punches are summed separately (a punch also marks its EMI paid).
     */
    async hasVerifiedPaymentForPtp(ptp) {
        const [[repaid], [punched]] = await Promise.all([
            db.queryAll(
                `SELECT COALESCE(SUM(amount + COALESCE(penalty_component, 0)), 0) AS total
                 FROM ${TABLES.REPAYMENTS}
                 WHERE loan_application_id = ? AND status = 'paid'
                   AND COALESCE(verified_at, paid_at) >= ?`,
                [ptp.loan_application_id, ptp.created_at]
            ),
            db.queryAll(
                `SELECT COALESCE(SUM(COALESCE(collected_amount, reference_amount)), 0) AS total
                 FROM ${TABLES.COLLECTION_PUNCHES}
                 WHERE loan_application_id = ? AND status = 'approved' AND approved_at >= ?`,
                [ptp.loan_application_id, ptp.created_at]
            ),
        ]);
        const promised = parseFloat(ptp.promise_amount) || 0;
        return Math.max(parseFloat(repaid?.total) || 0, parseFloat(punched?.total) || 0) >= promised;
    }

    /**
     * Resolve pending PTPs whose promise date is before today: kept if paid, otherwise broken.
     * Idempotent — only touches rows still pending.
     */
    async processExpiredPendingPtps() {
        await this.ensureCollectionTablesExist();
        const rows = await db.queryAll(
            `SELECT id, loan_application_id, promise_date, promise_amount, created_at
             FROM tbl_collection_ptp
             WHERE ptp_status = 'pending' AND promise_date < CURDATE()
             ORDER BY promise_date ASC, id ASC
             LIMIT 500`
        );

        const result = { checked: (rows || []).length, kept: 0, broken: 0, errors: 0 };
        for (const ptp of rows || []) {
            try {
                const paid = await this.hasVerifiedPaymentForPtp(ptp);
                const status = paid ? 'kept' : 'broken';
                const note = paid
                    ? 'Auto-kept — verified payment after promise'
                    : 'Auto-broken — promise date passed with no verified payment';
                const upd = await db.query(
                    `UPDATE tbl_collection_ptp
                     SET ptp_status = ?, remarks = CONCAT(COALESCE(remarks, ''), '\n[System]: ', ?), updated_at = NOW()
                     WHERE id = ? AND ptp_status = 'pending'`,
                    [status, note, ptp.id]
                );
                if ((upd?.affectedRows ?? upd?.[0]?.affectedRows ?? 0) === 0) continue;
                await this.syncFollowUpForLoan(ptp.loan_application_id, {
                    status,
                    adminId: null,
                    remarkLine: `PTP #${ptp.id} ${note}`,
                });
                result[status] += 1;
            } catch (err) {
                result.errors += 1;
                console.error(`[PTP] Auto-resolve failed for PTP #${ptp.id}:`, err.message);
            }
        }
        return result;
    }

    async updatePTPStatus(ptpId, status, remarks, adminId) {
        if (!['pending', 'kept', 'broken'].includes(status)) {
            throw new Error('Invalid PTP status');
        }

        await this.ensureCollectionTablesExist();

        const [ptp] = await db.queryAll('SELECT * FROM tbl_collection_ptp WHERE id = ?', [ptpId]);
        if (!ptp) {
            throw new Error('PTP record not found');
        }

        const connection = await db.beginTransaction();
        try {
            const statusNote = `[Admin #${adminId}]: ${remarks || 'Status updated to ' + status}`;
            await connection.execute(
                `UPDATE tbl_collection_ptp SET ptp_status = ?, remarks = CONCAT(COALESCE(remarks, ''), '\n', ?), updated_at = NOW() WHERE id = ?`,
                [status, statusNote, ptpId]
            );

            await this.syncFollowUpForLoan(
                ptp.loan_application_id,
                {
                    status,
                    adminId,
                    remarkLine: `PTP #${ptpId} marked as ${status}`
                },
                (sql, params) => connection.execute(sql, params)
            );

            await connection.execute(
                `INSERT INTO ${TABLES.COLLECTION_REMARKS}
                 (loan_application_id, admin_id, remark_type, remarks, created_at)
                 VALUES (?, ?, 'promise_to_pay', ?, NOW())`,
                [ptp.loan_application_id, adminId, `PTP #${ptpId} → ${status}. ${remarks || ''}`]
            );

            await db.commit(connection);
            return { success: true, ptpId, newStatus: status };
        } catch (err) {
            await db.rollback(connection);
            throw err;
        }
    }

    // ==========================================
    // SETTLEMENT REQUESTS (MAKER-CHECKER)
    // ==========================================

    async requestSettlement(settleData) {
        const { loanApplicationId, userId, adminId, originalDue, proposedAmount, reason } = settleData;

        const pending = await db.queryAll(
            `SELECT id FROM tbl_settlement_requests
             WHERE loan_application_id = ? AND status IN ('pending_approval', 'approved')
             LIMIT 1`,
            [loanApplicationId]
        );
        if (pending.length) {
            throw new Error('This loan already has an open settlement request');
        }

        const result = await db.insert('tbl_settlement_requests', {
            loan_application_id: loanApplicationId,
            user_id: userId,
            requested_by_admin: adminId,
            original_due_amount: originalDue,
            proposed_settlement_amount: proposedAmount,
            reason_for_settlement: reason,
            status: 'pending_approval'
        });

        return { id: result.insertId, status: 'pending_approval' };
    }

    /**
     * Action on a settlement request (Approve/Reject)
     * If approved, the loan is marked as settled once the payment is recorded
     */
    async approveSettlement(settleId, adminId, remarks, action = 'approved', roleCode = null) {
        if (!['approved', 'rejected'].includes(action)) throw new Error('Invalid action for settlement');

        const [existing] = await db.queryAll(
            'SELECT id, status, requested_by_admin FROM tbl_settlement_requests WHERE id = ?',
            [settleId]
        );
        if (!existing) throw new Error('Settlement request not found');
        if (existing.status !== 'pending_approval') {
            throw new Error('Only pending settlement requests can be approved or rejected');
        }
        // Super Admin may self-approve (single-operator shops). Other checkers stay maker-checker.
        const normalizedRole = String(roleCode || '')
            .trim()
            .toLowerCase()
            .replace(/\s+/g, '_');
        const allowSelfApprove = normalizedRole === 'super_admin';
        if (!allowSelfApprove && Number(existing.requested_by_admin) === Number(adminId)) {
            throw new Error('You cannot approve or reject a settlement request you created (maker-checker)');
        }

        const connection = await db.beginTransaction();
        try {
            // 1. Update Settlement Request Status
            await connection.execute(
                `UPDATE tbl_settlement_requests SET 
                status = ?, 
                approved_by_admin = ?, 
                approval_remarks = ?, 
                action_taken_at = NOW() 
                WHERE id = ?`,
                [action, adminId, remarks, settleId]
            );

            // 2. If approved, we don't close the loan YET. We wait for the payment.
            // But we can mark the loan as 'in_settlement' if we had such a status.
            // For now, we'll just keep it as is. The collection agent will see the approved settlement.

            await db.commit(connection);
            return { success: true, action };
        } catch (err) {
            await db.rollback(connection);
            throw err;
        }
    }

    /**
     * Record a payment for a settled loan and close it
     * This handles the waiver of remaining principal and penalties
     */
    async recordSettlementPayment(settleId, { amountPaid, paymentMode, adminId }) {
        const [settlement] = await db.queryAll('SELECT * FROM tbl_settlement_requests WHERE id = ?', [settleId]);
        if (!settlement) throw new Error('Settlement request not found');
        if (settlement.status !== 'approved') throw new Error('Settlement is not approved');

        const loanId = settlement.loan_application_id;
        const userId = settlement.user_id;
        const totalDue = parseFloat(settlement.original_due_amount);
        const settledAmount = parseFloat(settlement.proposed_settlement_amount);
        const waiverAmount = totalDue - amountPaid;

        if (amountPaid < settledAmount) {
            throw new Error(`Payment amount (₹${amountPaid}) is less than the agreed settlement amount (₹${settledAmount})`);
        }

        const loanBeforeClose = await db.select(
            TABLES.LOAN_APPLICATIONS,
            'application_status',
            'id = ?',
            [loanId]
        );

        const connection = await db.beginTransaction();
        try {
            // 1. Mark Settlement as Completed
            await connection.execute(
                "UPDATE tbl_settlement_requests SET status = 'settlement_paid', action_taken_at = NOW() WHERE id = ?",
                [settleId]
            );

            // Auto-resolve pending PTPs for this loan
            await connection.execute(`
                UPDATE tbl_collection_ptp 
                SET ptp_status = 'kept', remarks = CONCAT(COALESCE(remarks, ''), '\n[System]: Auto-resolved via settlement closure'), updated_at = NOW() 
                WHERE loan_application_id = ? AND ptp_status = 'pending'
            `, [loanId]);
            
            await this.syncFollowUpForLoan(
                loanId,
                { status: 'completed', adminId: null, remarkLine: 'Auto-resolved via settlement closure' },
                (sql, params) => connection.execute(sql, params)
            );

            // 2. Mark all pending repayments for this loan as 'paid' (or 'settled')
            const repaymentMode = ({
                UPI: 'upi',
                BANK_TRANSFER: 'netbanking',
                NEFT: 'netbanking',
                CASH: 'manual',
                OTHER: 'manual',
            })[String(paymentMode || '').trim().toUpperCase().replace(/\s+/g, '_')] || 'manual';
            await connection.execute(
                `UPDATE \`${TABLES.REPAYMENTS}\` SET 
                status = 'paid', 
                paid_at = NOW(), 
                payment_mode = ?
                WHERE loan_application_id = ? AND status = 'pending'`,
                [repaymentMode, loanId]
            );

            // 3. Mark Loan as Closed under Settlement (no NOC for settled loans; settlement letter issued instead)
            await connection.execute(
                `UPDATE \`${TABLES.LOAN_APPLICATIONS}\` SET 
                status_updated_at = IF(application_status <=> 'settlement_closed', status_updated_at, NOW()),
                application_status = 'settlement_closed',
                customer_status = 'closed',
                internal_status = 'closed',
                noc_status = 'none',
                noc_url = NULL,
                noc_eligible_at = NULL,
                noc_issued_at = NULL,
                closed_at = NOW(),
                updated_at = NOW() 
                WHERE id = ?`,
                [loanId]
            );

            // 4. Ledger Posting: 
            // - Debit Cash/Bank for amountPaid
            // - Credit Loan Receivable for Principal part of Due
            // - Credit Interest/Penalty Receivable for remaining
            // - Debit Interest/Penalty WAIVER (Expense) for the difference

            // For simplicity, we post:
            // Dr. Cash_At_Bank (Amount Paid)
            // Dr. Loan_Loss/Interest_Waiver (Waiver Amount)
            // Cr. Loan_Receivable (Total Original Due)

            await ledgerService.postBalancedEntry({
                transactionId: `SETTLE-${settleId}-${Date.now()}`,
                loanId,
                userId,
                entryType: 'SETTLEMENT',
                adminId,
                postings: [
                    { accountName: 'Cash_At_Bank', accountType: 'asset', debit: amountPaid, description: 'Settlement payment received' },
                    { accountName: 'Interest_Waiver_Expense', accountType: 'expense', debit: waiverAmount, description: `Amount waived in settlement #${settleId}` },
                    { accountName: 'Loan_Receivable', accountType: 'asset', credit: totalDue, description: 'Loan balance cleared via settlement' }
                ]
            });

            await db.commit(connection);

            try {
                const statusAuditService = require('../../loan/services/journey/statusAuditService');
                await statusAuditService.logApplicationStatusChange({
                    applicationId: loanId,
                    previousStatus: loanBeforeClose?.application_status || null,
                    newStatus: 'settlement_closed',
                    adminId,
                    userId,
                    reason: 'Settlement payment recorded',
                });
            } catch (auditErr) {
                console.error('[Collection] settlement status audit failed:', auditErr.message);
            }

            try {
                const {
                    issueSettlementLetter,
                    buildSettlementLetterAmounts,
                    sumPartPaymentsForLoan,
                } = require('../../loan/services/closure/settlementLetterService');
                const partPaidSum = await sumPartPaymentsForLoan(loanId);
                const letterAmounts = buildSettlementLetterAmounts({
                    originalDueNet: totalDue,
                    settlementCash: amountPaid,
                    partPaidSum,
                });
                await issueSettlementLetter(loanId, { amounts: letterAmounts });
            } catch (letterErr) {
                console.error('[Collection] Settlement letter failed:', letterErr.message);
            }

            try {
                const creditPolicyService = require('../../loan/services/credit-policy/creditPolicyService');
                await creditPolicyService.applySettlementBlock(userId, {
                    originalDue: totalDue,
                    proposedAmount: settledAmount,
                    settleId,
                    adminId,
                });
            } catch (creditErr) {
                console.error('[Collection] Settlement credit policy:', creditErr.message);
            }

            // 5. Record Event
            await eventService.recordEvent({
                eventType: 'LOAN_SETTLED',
                targetTable: TABLES.LOAN_APPLICATIONS,
                targetId: loanId,
                userId,
                payload: {
                    settleId,
                    amountPaid,
                    waiverAmount,
                    originalDue: totalDue
                }
            });

            return { success: true, message: 'Loan settled and closed successfully' };
        } catch (err) {
            await db.rollback(connection);
            throw err;
        }
    }

    // ==========================================
    // BUCKET-BASED AGENT ALLOCATION
    // ==========================================

    async allocateAgentsToBuckets({ executiveIds = null } = {}) {
        await this.ensureCollectionTablesExist();

        const overdueLoans = await db.queryAll(`
            SELECT la.id AS loan_application_id,
                   MAX(DATEDIFF(CURDATE(), r.due_date)) AS dpd
            FROM tbl_repayments r
            JOIN tbl_loan_applications la ON r.loan_application_id = la.id
            WHERE r.status = 'pending' AND r.due_date < CURDATE()
            GROUP BY la.id
        `);

        const agentParams = [];
        let executiveClause = '';
        if (Array.isArray(executiveIds)) {
            if (!executiveIds.length) {
                return {
                    assignedCount: 0,
                    mode: 'none',
                    emptyBuckets: [],
                    skipped: [],
                    message: 'Add a collection executive who reports to you before running allocation',
                };
            }
            executiveClause = ` AND a.id IN (${executiveIds.map(() => '?').join(',')})`;
            agentParams.push(...executiveIds);
        }

        const agents = await db.queryAll(`
            SELECT ca.admin_id, ca.bucket_id, ca.daily_workload_limit
            FROM tbl_collection_agents ca
            INNER JOIN ${TABLES.ADMINS} a ON a.id = ca.admin_id
            LEFT JOIN ${TABLES.ROLES} r ON r.id = a.role_id
            WHERE ca.is_active = 1
              AND a.status = 'active'
              AND COALESCE(r.role_code, a.role) = 'collection_executive'
              ${executiveClause}
        `, agentParams);
        const buckets = await db.queryAll('SELECT * FROM tbl_collection_buckets WHERE is_active = 1');

        if (!agents?.length) {
            return {
                assignedCount: 0,
                mode: 'none',
                emptyBuckets: (buckets || []).map((b) => b.bucket_name || b.bucket_code),
                skipped: [],
                message: 'Map a collection executive to a bucket before running allocation',
            };
        }

        const plan = planBucketAllocation(overdueLoans || [], agents, buckets || []);
        const chunkSize = 400;
        for (const [adminId, loanIds] of plan.updatesByAgent.entries()) {
            for (let i = 0; i < loanIds.length; i += chunkSize) {
                const slice = loanIds.slice(i, i + chunkSize);
                await db.query(
                    `UPDATE tbl_loan_applications
                     SET collection_assigned_to = ?
                     WHERE id IN (${slice.map(() => '?').join(',')})`,
                    [adminId, ...slice]
                );
            }
        }

        const emptyNote = plan.emptyBuckets.length
            ? ` Map an executive to: ${plan.emptyBuckets.join(', ')}.`
            : '';
        return {
            assignedCount: plan.assignedCount,
            mode: 'bucket',
            skipped: plan.skipped,
            emptyBuckets: plan.emptyBuckets,
            unmatched: plan.unmatched,
            message: `Assigned ${plan.assignedCount} loans.${emptyNote}`,
        };
    }

    async listCollectionBuckets() {
        return db.queryAll(
            `SELECT * FROM tbl_collection_buckets WHERE is_active = 1 ORDER BY min_dpd ASC`
        );
    }

    _executiveScope(executiveIds) {
        if (!Array.isArray(executiveIds)) return { sql: '', params: [] };
        if (!executiveIds.length) return { sql: ' AND 1 = 0', params: [] };
        return {
            sql: ` AND a.id IN (${executiveIds.map(() => '?').join(',')})`,
            params: executiveIds.map((id) => parseInt(id, 10)),
        };
    }

    async listCollectionAgents({ executiveIds = null } = {}) {
        const scope = this._executiveScope(executiveIds);
        return db.queryAll(`
            SELECT ca.*, a.full_name, a.email, a.mobile, a.parent_admin_id,
                   b.bucket_code, b.bucket_name, b.min_dpd, b.max_dpd
            FROM tbl_collection_agents ca
            INNER JOIN ${TABLES.ADMINS} a ON a.id = ca.admin_id
            LEFT JOIN ${TABLES.ROLES} r ON r.id = a.role_id
            LEFT JOIN tbl_collection_buckets b ON b.id = ca.bucket_id
            WHERE ca.is_active = 1
              AND COALESCE(r.role_code, a.role) = 'collection_executive'
              ${scope.sql}
            ORDER BY b.min_dpd ASC, a.full_name ASC
        `, scope.params);
    }

    async assertCollectionExecutive(adminId, { managerId = null } = {}) {
        const rows = await db.queryAll(`
            SELECT a.id, a.parent_admin_id, COALESCE(r.role_code, a.role) AS role_code
            FROM ${TABLES.ADMINS} a
            LEFT JOIN ${TABLES.ROLES} r ON r.id = a.role_id
            WHERE a.id = ? AND a.status = 'active'
            LIMIT 1
        `, [adminId]);
        const row = rows?.[0];
        if (!row || row.role_code !== 'collection_executive') {
            throw new Error('Select a collection executive');
        }
        if (managerId != null && Number(row.parent_admin_id) !== Number(managerId)) {
            throw new Error('You can only assign your own collection executives');
        }
        return row;
    }

    async upsertCollectionAgent({ adminId, bucketId, dailyWorkloadLimit = 50, isActive = 1, managerId = null }) {
        if (!adminId || !bucketId) throw new Error('adminId and bucketId are required');
        await this.assertCollectionExecutive(adminId, { managerId });
        const existing = await db.query(
            `SELECT id FROM tbl_collection_agents WHERE admin_id = ? AND bucket_id = ? LIMIT 1`,
            [adminId, bucketId]
        );
        if (existing?.id) {
            await db.query(
                `UPDATE tbl_collection_agents
                 SET daily_workload_limit = ?, is_active = ?
                 WHERE id = ?`,
                [dailyWorkloadLimit, isActive ? 1 : 0, existing.id]
            );
            return { id: existing.id, updated: true };
        }
        const result = await db.insert('tbl_collection_agents', {
            admin_id: adminId,
            bucket_id: bucketId,
            daily_workload_limit: dailyWorkloadLimit,
            is_active: isActive ? 1 : 0,
        });
        return { id: result.insertId, updated: false };
    }

    async listEligibleCollectionAdmins({ managerId = null } = {}) {
        const params = [];
        let managerClause = '';
        if (managerId != null) {
            managerClause = ' AND a.parent_admin_id = ?';
            params.push(parseInt(managerId, 10));
        }
        return db.queryAll(`
            SELECT a.id, a.full_name, a.email, a.parent_admin_id,
                   COALESCE(r.role_code, a.role) AS role_code
            FROM ${TABLES.ADMINS} a
            LEFT JOIN ${TABLES.ROLES} r ON r.id = a.role_id
            WHERE a.status = 'active'
              AND COALESCE(r.role_code, a.role) = 'collection_executive'
              ${managerClause}
            ORDER BY a.full_name ASC
        `, params);
    }

    async listTeamExecutiveIds(managerId) {
        const rows = await this.listEligibleCollectionAdmins({ managerId });
        return (rows || []).map((row) => row.id);
    }

    async getTeamOverview({ managerId = null } = {}) {
        const params = [];
        let managerClause = '';
        if (managerId != null) {
            managerClause = ' AND a.parent_admin_id = ?';
            params.push(parseInt(managerId, 10));
        }
        return db.queryAll(`
            SELECT
                a.id,
                a.full_name,
                a.email,
                COUNT(DISTINCT la.id) AS assigned_loans,
                COUNT(DISTINCT CASE
                    WHEN p.ptp_status = 'pending' AND p.promise_date = CURDATE() THEN p.id
                END) AS ptp_due,
                COUNT(DISTINCT CASE
                    WHEN cf.next_follow_up_date IS NOT NULL
                     AND cf.next_follow_up_date < DATE_ADD(CURDATE(), INTERVAL 1 DAY)
                     AND COALESCE(cf.follow_up_status, '') NOT IN ('completed', 'closed')
                    THEN cf.id
                END) AS followups_due,
                COUNT(DISTINCT CASE WHEN rv.loan_application_id IS NOT NULL THEN la.id END) AS visits_due,
                COUNT(DISTINCT CASE WHEN cp.status = 'pending_approval' THEN cp.id END) AS punches_pending
            FROM ${TABLES.ADMINS} a
            LEFT JOIN ${TABLES.ROLES} r ON r.id = a.role_id
            LEFT JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.collection_assigned_to = a.id
            LEFT JOIN tbl_collection_ptp p ON p.loan_application_id = la.id
            LEFT JOIN ${TABLES.COLLECTION_FOLLOWUPS} cf ON cf.loan_application_id = la.id
            LEFT JOIN ${TABLES.COLLECTION_PUNCHES} cp ON cp.loan_application_id = la.id
            LEFT JOIN (
                SELECT DISTINCT loan_application_id
                FROM ${TABLES.REPAYMENTS}
                WHERE status = 'pending'
                  AND due_date <= DATE_SUB(CURDATE(), INTERVAL 10 DAY)
            ) rv ON rv.loan_application_id = la.id
            WHERE a.status = 'active'
              AND COALESCE(r.role_code, a.role) = 'collection_executive'
              ${managerClause}
            GROUP BY a.id, a.full_name, a.email
            ORDER BY a.full_name ASC
        `, params);
    }

    /**
     * Today's work queue for collection agents/managers.
     * assignedTo null = whole book. [] = nobody. ids filter collection_assigned_to.
     */
    async getTodayWorkQueue({ assignedTo = null } = {}) {
        const assign = collectionAssignSql('la.collection_assigned_to', assignedTo);
        const followWhere = `
            cf.next_follow_up_date IS NOT NULL
            AND cf.next_follow_up_date < DATE_ADD(CURDATE(), INTERVAL 1 DAY)
            AND COALESCE(cf.follow_up_status, '') NOT IN ('completed', 'closed')
            ${assign.sql}
        `;
        const visitWhere = `
            r.status = 'pending'
            AND r.due_date < CURDATE()
            AND (
                COALESCE(cf.is_visit_required, 0) = 1
                OR r.due_date <= DATE_SUB(CURDATE(), INTERVAL 10 DAY)
            )
            ${assign.sql}
        `;
        const ptpWhere = `p.ptp_status = 'pending' AND p.promise_date = CURDATE() ${assign.sql}`;
        const punchWhere = `cp.status = 'pending_approval' ${assign.sql}`;

        const countOf = async (sql, params) => {
            const [row] = await db.queryAll(sql, params);
            return Number(row?.total || 0);
        };

        const [
            ptpDueToday,
            followUpsDue,
            visitRequired,
            punchesPending,
            ptpCount,
            followCount,
            visitCount,
            punchCount,
        ] = await Promise.all([
            db.queryAll(
                `SELECT p.id, p.loan_application_id, p.user_id, p.promise_date, p.promise_amount, p.ptp_status,
                        up.full_name AS borrower_name, la.loan_account_number, la.lead_id, la.collection_assigned_to
                 FROM tbl_collection_ptp p
                 INNER JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = p.loan_application_id
                 LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = p.user_id
                 WHERE ${ptpWhere}
                 ORDER BY p.promise_amount DESC
                 LIMIT 100`,
                assign.params
            ),
            db.queryAll(
                `SELECT cf.loan_application_id, cf.next_follow_up_date, cf.follow_up_status, cf.is_visit_required,
                        up.full_name AS borrower_name, la.loan_account_number, la.lead_id, la.user_id, la.collection_assigned_to
                 FROM ${TABLES.COLLECTION_FOLLOWUPS} cf
                 INNER JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = cf.loan_application_id
                 LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = la.user_id
                 WHERE ${followWhere}
                 ORDER BY cf.next_follow_up_date ASC
                 LIMIT 100`,
                assign.params
            ),
            db.queryAll(
                `SELECT la.id AS loan_application_id, la.user_id, la.loan_account_number, la.lead_id, la.collection_assigned_to,
                        up.full_name AS borrower_name,
                        MAX(DATEDIFF(CURDATE(), r.due_date)) AS max_dpd
                 FROM ${TABLES.LOAN_APPLICATIONS} la
                 INNER JOIN ${TABLES.REPAYMENTS} r ON r.loan_application_id = la.id AND r.status = 'pending'
                 LEFT JOIN ${TABLES.COLLECTION_FOLLOWUPS} cf ON cf.loan_application_id = la.id
                 LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = la.user_id
                 WHERE ${visitWhere}
                 GROUP BY la.id, la.user_id, la.loan_account_number, la.lead_id, la.collection_assigned_to, up.full_name
                 ORDER BY max_dpd DESC
                 LIMIT 100`,
                assign.params
            ),
            db.queryAll(
                `SELECT cp.id, cp.loan_application_id, cp.collected_amount, cp.collection_type, cp.status, cp.created_at,
                        la.loan_account_number, la.lead_id, la.user_id, up.full_name AS borrower_name
                 FROM ${TABLES.COLLECTION_PUNCHES} cp
                 INNER JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = cp.loan_application_id
                 LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = la.user_id
                 WHERE ${punchWhere}
                 ORDER BY cp.created_at ASC
                 LIMIT 100`,
                assign.params
            ),
            countOf(
                `SELECT COUNT(*) AS total
                 FROM tbl_collection_ptp p
                 INNER JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = p.loan_application_id
                 WHERE ${ptpWhere}`,
                assign.params
            ),
            countOf(
                `SELECT COUNT(*) AS total
                 FROM ${TABLES.COLLECTION_FOLLOWUPS} cf
                 INNER JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = cf.loan_application_id
                 WHERE ${followWhere}`,
                assign.params
            ),
            countOf(
                `SELECT COUNT(*) AS total FROM (
                    SELECT la.id
                    FROM ${TABLES.LOAN_APPLICATIONS} la
                    INNER JOIN ${TABLES.REPAYMENTS} r ON r.loan_application_id = la.id AND r.status = 'pending'
                    LEFT JOIN ${TABLES.COLLECTION_FOLLOWUPS} cf ON cf.loan_application_id = la.id
                    WHERE ${visitWhere}
                    GROUP BY la.id
                 ) visit_loans`,
                assign.params
            ),
            countOf(
                `SELECT COUNT(*) AS total
                 FROM ${TABLES.COLLECTION_PUNCHES} cp
                 INNER JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = cp.loan_application_id
                 WHERE ${punchWhere}`,
                assign.params
            ),
        ]);

        const mapRef = (rows) =>
            (rows || []).map((r) => ({
                ...r,
                application_number: publicLoanRef(r),
            }));

        return {
            ptpDueToday: mapRef(ptpDueToday),
            followUpsDue: mapRef(followUpsDue),
            visitRequired: mapRef(visitRequired),
            punchesPending: mapRef(punchesPending),
            counts: {
                ptpDueToday: ptpCount,
                followUpsDue: followCount,
                visitRequired: visitCount,
                punchesPending: punchCount,
            },
        };
    }

    /**
     * Collector productivity MIS rows (by assigned agent).
     */
    async getCollectorProductivity({ startDate, endDate } = {}) {
        const start = startDate || moment().startOf('month').format('YYYY-MM-DD');
        const end = endDate || moment().endOf('month').format('YYYY-MM-DD');

        const rows = await db.queryAll(
            `
            SELECT
                a.id AS admin_id,
                a.full_name AS collector_name,
                COUNT(DISTINCT CASE WHEN la.collection_assigned_to = a.id THEN la.id END) AS assigned_loans,
                COUNT(DISTINCT CASE WHEN p.ptp_status = 'kept' THEN p.id END) AS ptp_kept,
                COUNT(DISTINCT CASE WHEN p.ptp_status = 'broken' THEN p.id END) AS ptp_broken,
                COUNT(DISTINCT CASE WHEN p.ptp_status = 'pending' THEN p.id END) AS ptp_pending,
                COUNT(DISTINCT CASE WHEN cp.status = 'approved' THEN cp.id END) AS punches_approved,
                COALESCE(SUM(CASE WHEN cp.status = 'approved' THEN cp.collected_amount ELSE 0 END), 0) AS amount_collected
            FROM ${TABLES.ADMINS} a
            LEFT JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.collection_assigned_to = a.id
            LEFT JOIN ${TABLES.ROLES} role_row ON role_row.id = a.role_id
            LEFT JOIN tbl_collection_ptp p
              ON p.loan_application_id = la.id
             AND DATE(p.updated_at) BETWEEN ? AND ?
            LEFT JOIN ${TABLES.COLLECTION_PUNCHES} cp
              ON cp.loan_application_id = la.id
             AND cp.status = 'approved'
             AND DATE(COALESCE(cp.approved_at, cp.created_at)) BETWEEN ? AND ?
            WHERE a.status = 'active'
              AND COALESCE(role_row.role_code, a.role) = 'collection_executive'
            GROUP BY a.id, a.full_name
            HAVING assigned_loans > 0 OR punches_approved > 0 OR ptp_kept > 0
            ORDER BY amount_collected DESC, a.full_name ASC
            `,
            [start, end, start, end]
        );

        return {
            startDate: start,
            endDate: end,
            rows: (rows || []).map((r) => {
                const kept = Number(r.ptp_kept || 0);
                const broken = Number(r.ptp_broken || 0);
                const decided = kept + broken;
                return {
                    adminId: r.admin_id,
                    collectorName: r.collector_name || '',
                    assignedLoans: Number(r.assigned_loans || 0),
                    ptpKept: kept,
                    ptpBroken: broken,
                    ptpPending: Number(r.ptp_pending || 0),
                    ptpKeptPct: decided > 0 ? Math.round((kept / decided) * 1000) / 10 : 0,
                    punchesApproved: Number(r.punches_approved || 0),
                    amountCollected: parseFloat(r.amount_collected || 0),
                };
            }),
        };
    }

    async exportCollectorProductivityMIS(filters = {}) {
        const XLSX = require('xlsx');
        const { startDate, endDate, rows } = await this.getCollectorProductivity(filters);
        const format = String(filters.format || 'csv').toLowerCase() === 'xlsx' ? 'xlsx' : 'csv';
        const headers = [
            'Collector Name',
            'Assigned Loans',
            'PTP Kept',
            'PTP Broken',
            'PTP Pending',
            'PTP Kept %',
            'Punches Approved',
            'Amount Collected',
        ];
        const sheetRows = rows.map((r) => ({
            'Collector Name': r.collectorName,
            'Assigned Loans': r.assignedLoans,
            'PTP Kept': r.ptpKept,
            'PTP Broken': r.ptpBroken,
            'PTP Pending': r.ptpPending,
            'PTP Kept %': r.ptpKeptPct,
            'Punches Approved': r.punchesApproved,
            'Amount Collected': r.amountCollected,
        }));
        const fileBase = `Collector_Productivity_${startDate}_${endDate}`;
        if (format === 'xlsx') {
            const workbook = XLSX.utils.book_new();
            const worksheet = XLSX.utils.json_to_sheet(sheetRows.length ? sheetRows : [{}], { header: headers });
            XLSX.utils.book_append_sheet(workbook, worksheet, 'Productivity');
            return {
                format: 'xlsx',
                fileName: `${fileBase}.xlsx`,
                contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                body: XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }),
                rowCount: rows.length,
                startDate,
                endDate,
            };
        }
        const escapeCsv = (val) => {
            if (val === null || val === undefined) return '';
            const s = String(val);
            if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
            return s;
        };
        const lines = [headers.join(',')];
        for (const r of sheetRows) lines.push(headers.map((h) => escapeCsv(r[h])).join(','));
        return {
            format: 'csv',
            fileName: `${fileBase}.csv`,
            contentType: 'text/csv',
            body: lines.join('\n'),
            rowCount: rows.length,
            startDate,
            endDate,
        };
    }

    /**
     * Search for loans eligible for settlement
     * @param {string} query - Application number, mobile, or borrower name
     * @returns {Array} List of matching loans with basic info
     */
    async searchLoansForSettlement(query) {
        const term = String(query || '').trim();
        let idSql = `
            SELECT la.id
            FROM \`${TABLES.LOAN_APPLICATIONS}\` la
            LEFT JOIN \`${TABLES.USERS}\` u ON la.user_id = u.id
            LEFT JOIN \`${TABLES.USER_PROFILES}\` up ON la.user_id = up.user_id
            WHERE la.application_status IS NOT NULL
              AND la.application_status NOT IN ('draft', 'cancelled', 'rejected')
        `;
        const params = [];

        if (term.length >= 2) {
            const digits = term.replace(/\D/g, '');
            if (/^[A-Za-z0-9_-]{6,}$/.test(term) && digits.length < 10) {
                idSql += ` AND (la.lead_id = ? OR la.lead_id LIKE ? OR la.loan_account_number = ? OR la.loan_account_number LIKE ? OR CAST(la.id AS CHAR) = ?)`;
                params.push(term.toUpperCase(), `${term.toUpperCase()}%`, term.toUpperCase(), `${term.toUpperCase()}%`, term);
            } else if (digits.length >= 10) {
                const last10 = digits.slice(-10);
                idSql += ` AND (
                    u.mobile_last10 = ?
                    OR up.mobile_last10 = ?
                    OR la.lead_id = ?
                    OR la.loan_account_number = ?
                    OR CAST(la.id AS CHAR) = ?
                )`;
                params.push(last10, last10, term.toUpperCase(), term.toUpperCase(), term);
            } else {
                const like = `${term}%`;
                idSql += ` AND (
                    la.lead_id LIKE ?
                    OR la.loan_account_number LIKE ?
                    OR u.mobile LIKE ?
                    OR up.mobile LIKE ?
                    OR up.full_name LIKE ?
                    OR CAST(la.id AS CHAR) LIKE ?
                )`;
                params.push(`${term.toUpperCase()}%`, `${term.toUpperCase()}%`, like, like, like, like);
            }
        } else {
            idSql += ` AND la.application_status IN ('disbursed', 'defaulted', 'closed', 'payment_pending', 'mandate_pending', 'active', 'overdue')
                AND EXISTS (
                    SELECT 1 FROM \`${TABLES.REPAYMENTS}\` r
                    WHERE r.loan_application_id = la.id
                      AND r.status = 'pending'
                      AND r.due_date <= CURDATE()
                )`;
        }

        idSql += ' ORDER BY la.updated_at DESC LIMIT 25';
        const idRows = await db.queryAll(idSql, params);
        const loanIds = (idRows || []).map((row) => Number(row.id)).filter((id) => id > 0);
        if (!loanIds.length) return [];

        const placeholders = loanIds.map(() => '?').join(',');
        const rows = await db.queryAll(
            `SELECT
                la.id,
                la.lead_id,
                la.loan_account_number,
                la.user_id,
                up.full_name,
                COALESCE(u.mobile, up.mobile) AS mobile,
                la.application_status AS status,
                la.principal_amount,
                GREATEST(0, DATEDIFF(CURDATE(), rs.min_pending_due)) AS dpd,
                COALESCE(rs.total_outstanding, 0) AS total_outstanding
             FROM \`${TABLES.LOAN_APPLICATIONS}\` la
             LEFT JOIN \`${TABLES.USERS}\` u ON la.user_id = u.id
             LEFT JOIN \`${TABLES.USER_PROFILES}\` up ON la.user_id = up.user_id
             LEFT JOIN (
                SELECT
                    loan_application_id,
                    MIN(due_date) AS min_pending_due,
                    COALESCE(SUM(amount + COALESCE(penalty_component, 0)), 0) AS total_outstanding
                FROM \`${TABLES.REPAYMENTS}\`
                WHERE status = 'pending' AND loan_application_id IN (${placeholders})
                GROUP BY loan_application_id
             ) rs ON rs.loan_application_id = la.id
             WHERE la.id IN (${placeholders})
             ORDER BY dpd DESC, total_outstanding DESC, la.updated_at DESC`,
            [...loanIds, ...loanIds]
        );
        return (rows || []).map((r) => ({
            ...r,
            application_number: publicLoanRef(r),
        }));
    }

    /**
     * Get exact settlement details (outstanding) for a loan
     * @param {number} loanApplicationId 
     * @returns {Object} Outstanding breakdown
     */
    async getLoanSettlementDetails(loanApplicationId) {
        // Unpaid repayments: under_review (customer proof not yet verified) still counts as outstanding
        const repayments = await db.queryAll(`
            SELECT 
                id,
                amount as principal,
                COALESCE(penalty_component, 0) as stored_penalty,
                due_date,
                DATE_FORMAT(due_date, '%Y-%m-%d') as due_ymd,
                DATEDIFF(CURDATE(), due_date) as days_overdue
            FROM \`${TABLES.REPAYMENTS}\`
            WHERE loan_application_id = ? AND status IN ('pending', 'under_review')
        `, [loanApplicationId]);
        const nextEmiDueDate = repayments.map((r) => r.due_ymd).filter(Boolean).sort()[0] || null;

        let totalPrincipal = 0;
        let totalPenalty = 0;

        for (const rep of repayments) {
            totalPrincipal += parseFloat(rep.principal);
            
            // Recalculate real-time penalty if overdue
            const daysOverdue = Math.max(0, rep.days_overdue || 0);
            const realTimePenalty = this.calculatePenalty(rep.principal, daysOverdue);
            
            // Use the higher of stored or real-time penalty
            totalPenalty += Math.max(parseFloat(rep.stored_penalty || 0), realTimePenalty);
        }

        const loan = await db.queryAll(`
            SELECT la.lead_id, la.loan_account_number, up.full_name, la.user_id,
                   COALESCE(u.mobile, up.mobile) AS mobile
            FROM \`${TABLES.LOAN_APPLICATIONS}\` la
            LEFT JOIN \`${TABLES.USERS}\` u ON la.user_id = u.id
            LEFT JOIN \`${TABLES.USER_PROFILES}\` up ON la.user_id = up.user_id
            WHERE la.id = ?
        `, [loanApplicationId]);

        let partPayments = [];
        try {
            partPayments = await db.queryAll(
                `SELECT amount, payment_date, allocated_amount
                 FROM tbl_part_payments
                 WHERE loan_application_id = ? AND status IN ('recorded', 'allocated')`,
                [loanApplicationId]
            );
        } catch (err) {
            partPayments = [];
        }

        const balance = computeBalanceAfterPartPayments({
            repayments: (repayments || []).map((rep) => ({
                id: rep.id,
                amount: rep.principal,
                due_date: rep.due_date,
                status: 'pending',
                penalty_component: rep.stored_penalty,
            })),
            partPayments,
        });
        let principalOutstanding = balance.unpaidBeforeFine;
        let penaltyOutstanding = balance.lateCharge;
        let totalOutstanding = balance.payable;
        if (balance.partPaid <= 0.001) {
            principalOutstanding = Math.round(totalPrincipal * 1000) / 1000;
            penaltyOutstanding = Math.round(totalPenalty * 1000) / 1000;
            totalOutstanding = Math.round((totalPrincipal + totalPenalty) * 1000) / 1000;
        }

        return {
            loanApplicationId,
            applicationNumber: publicLoanRef(loan[0]),
            leadId: loan[0]?.lead_id || null,
            loanAccountNumber: loan[0]?.loan_account_number || null,
            borrowerName: loan[0]?.full_name,
            mobile: loan[0]?.mobile,
            userId: loan[0]?.user_id,
            principalOutstanding,
            penaltyOutstanding,
            totalOutstanding,
            contractDue: balance.contractDue,
            partPaid: balance.partPaid,
            partPaidOn: balance.partPaidOn,
            unpaidBeforeFine: balance.unpaidBeforeFine,
            penaltySteps: balance.steps,
            fineNote: balance.fineNote,
            nextEmiDueDate,
        };
    }

    /**
     * Sync visit requirement in followups table
     */
    async syncVisitRequirement(loanApplicationId, isRequired) {
        try {
            await this.ensureCollectionTablesExist();
            const existing = await db.select(TABLES.COLLECTION_FOLLOWUPS, 'id, is_visit_required', 'loan_application_id = ?', [loanApplicationId]);
            if (existing) {
                if (existing.is_visit_required !== (isRequired ? 1 : 0)) {
                    await db.update(TABLES.COLLECTION_FOLLOWUPS, {
                        is_visit_required: isRequired ? 1 : 0,
                        updated_at: getDbTimestamp()
                    }, 'loan_application_id = ?', [loanApplicationId]);
                }
            } else {
                await db.query(
                    `INSERT INTO ${TABLES.COLLECTION_FOLLOWUPS}
                     (loan_application_id, follow_up_type, follow_up_status, is_visit_required, created_at)
                     VALUES (?, 'visit', 'pending', ?, NOW())`,
                    [loanApplicationId, isRequired ? 1 : 0]
                );
            }
        } catch (error) {
            console.error('Visit Requirement Sync Error:', error);
        }
    }
}

module.exports = new CollectionService();
