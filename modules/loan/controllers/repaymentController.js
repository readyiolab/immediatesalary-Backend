const db = require('../../../config/database');
const moment = require('moment');
const notificationService = require('../../../services/notification/notificationService');
const { getDbTimestamp } = require('../../../utils/common/helpers');
const TABLES = require('../../../config/tables');
const { APPLICATION_STATUS, PENAL_INTEREST_RATE } = require('../../../config/constants');
const { clearCache } = require('../../../middleware/cacheMiddleware');
const { verifyRepaymentPaid } = require('../services/repayment/repaymentVerificationService');
const { notifyApprovalsChanged } = require('../../collection/services/collectionApprovalSummaryService');

const calculateRealTimePenalty = (amount, dueDate) => {
    if (!dueDate) return 0;
    const today = moment().startOf('day');
    const due = moment(dueDate).startOf('day');
    
    if (today.isAfter(due)) {
        const daysOverdue = today.diff(due, 'days');
        const penalty = parseFloat(amount) * PENAL_INTEREST_RATE * daysOverdue;
        return Math.round(penalty * 1000) / 1000;
    }
    return 0;
};

const customerFacingLoanRef = (loan = {}) =>
    loan.loan_account_number || loan.lead_id || null;

const mapRepayment = (r, companyInfo = {}, loanRef = '') => {
    let status = r.status;
    // Check if pending and overdue
    if (status === 'pending' && r.due_date && moment(r.due_date).isBefore(moment(), 'day')) {
        status = 'overdue';
    }

    const storedPenalty = parseFloat(r.penalty_component || 0);
    const realtimePenalty = status === 'overdue' ? calculateRealTimePenalty(r.amount, r.due_date) : 0;
    const penalty = Math.max(storedPenalty, realtimePenalty);
    
    const originalAmount = parseFloat(r.amount);
    const totalAmount = originalAmount + penalty;

    // Generate UPI String
    let upiString = '';
    const upiReference = r.transaction_id || `LNREP${r.id}`;
    
    if (companyInfo.upiId && status !== 'paid') {
        const params = new URLSearchParams({
            pa: companyInfo.upiId,
            pn: companyInfo.accountName || 'LENDIGO MICROCARE FOUNDATION',
            tr: upiReference, // Transaction Reference for reconciliation
            tn: loanRef ? `EMI ${r.emi_number} - ${loanRef}` : `EMI ${r.emi_number}`, // Note
            am: totalAmount.toFixed(3),
            cu: 'INR'
        }).toString();
        upiString = `upi://pay?${params}`;
    }

    return {
        id: r.id,
        emiNumber: r.emi_number,
        amount: totalAmount, // Include penalty in displayed amount
        originalAmount: originalAmount,
        penaltyAmount: penalty,
        isOverdue: status === 'overdue',
        daysOverdue: status === 'overdue' ? moment().startOf('day').diff(moment(r.due_date).startOf('day'), 'days') : 0,
        dueDate: r.due_date,
        status: status,
        paidAt: r.payment_date || r.paid_at, // Use payment_date if available
        utrNumber: r.utr_number,
        screenshotPath: r.screenshot_path,
        rejectionReason: r.rejection_reason,
        verifiedAt: r.verified_at,
        verifiedBy: r.verified_by,
        upiString: upiString,
        upiReference: upiReference
    };
};

// generateEMIs removed - logic moved to adminService on disbursal

const LOAN_REPAY_COLUMNS =
    'id, lead_id, loan_account_number, application_status, user_id, principal_amount, approved_amount, tenure_days, applied_interest_rate_daily, total_repayment_amount, total_payable, disbursed_at, due_date';

const REPAYMENT_LIST_COLUMNS =
    'id, emi_number, amount, due_date, status, penalty_component, transaction_id, payment_date, paid_at, utr_number, screenshot_path, rejection_reason, verified_at, verified_by';

const COMPANY_INFO = () => ({
    accountName: process.env.COMPANY_ACCOUNT_NAME || 'LENDIGO MICROCARE FOUNDATION',
    upiId: process.env.COMPANY_UPI_ID || 'akmef70147219@barodampay',
});

async function resolveDailyRate(loan) {
    let dailyRatePercent = parseFloat(loan.applied_interest_rate_daily || 0);
    if (dailyRatePercent) return dailyRatePercent;
    // Prefer rate already joined on the loan row (admin lean path)
    dailyRatePercent = parseFloat(loan.product_default_interest_rate_daily || 0);
    if (dailyRatePercent) return dailyRatePercent;
    try {
        const { getLoanTerms } = require('../../../config/loanTermsDefaults');
        return parseFloat(getLoanTerms().roi_pct_daily || 1) || 1;
    } catch (_) {
        return 1;
    }
}

function buildPrepaymentInfo(loan, repaymentRows, companyInfo, dailyRatePercent) {
    if (loan.application_status !== 'disbursed' || !loan.disbursed_at) return null;
    try {
        const principal = parseFloat(loan.approved_amount || loan.principal_amount || 0);
        const paidAmountOriginal = repaymentRows
            .filter((r) => r.status === 'paid')
            .reduce((sum, r) => sum + parseFloat(r.amount), 0);

        const disbursedAt = moment(loan.disbursed_at).startOf('day');
        const today = moment().startOf('day');
        const daysUsed = today.diff(disbursedAt, 'days') || 1;
        const originalTenureDays = parseInt(loan.tenure_days) || 30;

        const proRataInterest = Math.round(principal * dailyRatePercent * daysUsed * 10) / 1000;
        const fullInterest = Math.round(principal * dailyRatePercent * originalTenureDays * 10) / 1000;
        const outstandingPrincipal = principal - paidAmountOriginal;
        const totalPrepaymentAmount = outstandingPrincipal + proRataInterest;

        const firstPendingEmi = repaymentRows.find((r) => r.status !== 'paid') || repaymentRows[0];
        const upiReference = firstPendingEmi ? `LNREP${firstPendingEmi.id}` : `LNPRE${loan.id}`;
        const loanRef = customerFacingLoanRef(loan);
        const params = new URLSearchParams({
            pa: companyInfo.upiId,
            pn: companyInfo.accountName || 'LENDIGO MICROCARE FOUNDATION',
            tr: upiReference,
            tn: loanRef ? `Full Prepayment - ${loanRef}` : 'Full Prepayment',
            am: totalPrepaymentAmount.toFixed(3),
            cu: 'INR',
        }).toString();

        return {
            prepaymentDate: today.format('YYYY-MM-DD'),
            disbursedAt: disbursedAt.format('YYYY-MM-DD'),
            daysUsed,
            originalTenureDays,
            dailyInterestRate: dailyRatePercent,
            outstandingPrincipal,
            proRataInterest,
            fullTenureInterest: fullInterest,
            interestSaved: fullInterest - proRataInterest,
            totalPrepaymentAmount,
            upiString: `upi://pay?${params}`,
            upiReference,
        };
    } catch (prepayErr) {
        console.error('Prepayment calc error:', prepayErr);
        return null;
    }
}

function buildRepaymentPayload(loan, repaymentRows, extras = {}) {
    const companyInfo = COMPANY_INFO();
    const rows = Array.isArray(repaymentRows) ? repaymentRows : [];
    const mappedRepayments = rows.map((r) => mapRepayment(r, companyInfo, customerFacingLoanRef(loan)));

    const totalAmount = mappedRepayments.reduce((sum, r) => sum + parseFloat(r.amount), 0);

    // Part payments tracking
    const partPaymentsList = Array.isArray(extras.partPayments) ? extras.partPayments : [];
    const totalPartPaid = partPaymentsList.reduce((sum, p) => sum + (parseFloat(p.amount) || 0), 0);

    // Paid EMIs that were NOT paid via part_payment allocation (avoids double counting)
    const emiPaidTotal = mappedRepayments
        .filter((r) => r.status === 'paid' && String(r.paymentMode || '').toLowerCase() !== 'part_payment')
        .reduce((sum, r) => sum + parseFloat(r.amount), 0);

    const paidAmount = Math.min(totalAmount, emiPaidTotal + totalPartPaid);
    const underReviewAmount = mappedRepayments
        .filter((r) => r.status === 'under_review')
        .reduce((sum, r) => sum + parseFloat(r.amount), 0);

    const pendingAmount = Math.max(0, totalAmount - paidAmount);

    let loanStatus = 'Active';
    if (pendingAmount <= 0.01 && mappedRepayments.length) loanStatus = 'Paid';
    else if (mappedRepayments.some((r) => r.status === 'overdue')) loanStatus = 'Overdue';

    return {
        loanId: loan.id,
        applicationNumber: customerFacingLoanRef(loan),
        leadId: loan.lead_id || null,
        loanAccountNumber: loan.loan_account_number || null,
        applicationStatus: loan.application_status,
        approvedAmount: loan.approved_amount,
        principalAmount: loan.principal_amount,
        loanStatus,
        totalAmount,
        paidAmount,
        underReviewAmount,
        pendingAmount,
        isBullet: mappedRepayments.length === 1,
        emis: mappedRepayments,
        prepayment: extras.prepayment || null,
        partPayments: partPaymentsList,
        customer: extras.customer ?? null,
    };
}

/**
 * Lean + full bootstrap for customer Repayments page.
 * One JOIN for loan+settlement, one EMI query — no dashboard / no N+1.
 */
exports.getActiveRepaymentLoan = async (req, res) => {
    try {
        const userId = req.user?.id || req.user?.userId;
        if (!userId) {
            return res.status(401).json({ status: 0, message: 'Unauthorized' });
        }

        // Single query: active loan LEFT JOIN approved settlement (no second round-trip)
        const loan = await db.query(
            `SELECT
                la.id, la.lead_id, la.loan_account_number, la.application_status,
                la.user_id, la.principal_amount, la.approved_amount, la.tenure_days,
                la.applied_interest_rate_daily, la.total_repayment_amount, la.total_payable,
                la.disbursed_at, la.due_date,
                sr.id AS settlement_id,
                sr.proposed_settlement_amount AS settlement_amount,
                sr.valid_until_date AS settlement_valid_until,
                sr.status AS settlement_status
             FROM ${TABLES.LOAN_APPLICATIONS} la
             LEFT JOIN tbl_settlement_requests sr
               ON sr.loan_application_id = la.id AND sr.status = 'approved'
             WHERE la.user_id = ?
               AND la.application_status IN (?, ?, ?)
             ORDER BY
               CASE la.application_status
                 WHEN 'disbursed' THEN 0
                 WHEN 'defaulted' THEN 1
                 ELSE 2
               END,
               COALESCE(la.disbursed_at, la.created_at) DESC
             LIMIT 1`,
            [
                userId,
                APPLICATION_STATUS.DISBURSED,
                APPLICATION_STATUS.DEFAULTED,
                APPLICATION_STATUS.CLOSED,
            ]
        );

        if (!loan) {
            return res.status(200).json({ status: 1, data: null });
        }

        const activeSettlement = loan.settlement_id
            ? {
                  id: loan.settlement_id,
                  settlement_amount: loan.settlement_amount,
                  proposed_settlement_amount: loan.settlement_amount,
                  valid_until: loan.settlement_valid_until,
                  valid_until_date: loan.settlement_valid_until,
                  status: loan.settlement_status || 'approved',
              }
            : null;

        // Fetch EMIs and part-payments in parallel
        const [repayments, partPayments] = await Promise.all([
            db.selectAll(
                'tbl_repayments',
                REPAYMENT_LIST_COLUMNS,
                'loan_application_id = ?',
                [loan.id],
                'ORDER BY emi_number ASC'
            ),
            (async () => {
                try {
                    const partPaymentService = require('../services/repayment/partPaymentService');
                    return await partPaymentService.getPartPayments(loan.id);
                } catch {
                    return [];
                }
            })(),
        ]);

        const dailyRate = await resolveDailyRate(loan);
        const prepayment = buildPrepaymentInfo(loan, repayments || [], COMPANY_INFO(), dailyRate);
        const details = buildRepaymentPayload(loan, repayments, { prepayment, partPayments: partPayments || [], customer: null });

        return res.status(200).json({
            status: 1,
            data: {
                loanId: loan.id,
                applicationNumber: customerFacingLoanRef(loan),
                leadId: loan.lead_id || null,
                loanAccountNumber: loan.loan_account_number || null,
                applicationStatus: loan.application_status,
                activeSettlement,
                // Full page payload embedded — avoids second HTTP round-trip
                details,
            },
        });
    } catch (error) {
        console.error('Get Active Repayment Loan Error:', error);
        return res.status(500).json({ status: 0, message: 'Internal Server Error' });
    }
};

exports.getRepaymentDetails = async (req, res) => {
    try {
        const { applicationId } = req.params;
        const loanId = applicationId;
        const isAdmin = Boolean(req.user?.isAdmin);

        // Reuse ownership middleware loan row when it already has repayment columns (avoids N+1/double SELECT)
        const cachedLoan = req.loanApplication;
        const hasRichLoan =
            cachedLoan &&
            String(cachedLoan.id) === String(loanId) &&
            (cachedLoan.application_status != null || cachedLoan.disbursed_at != null);

        const partPaymentPromise = (async () => {
            try {
                const partPaymentService = require('../services/repayment/partPaymentService');
                return await partPaymentService.getPartPayments(loanId);
            } catch (ppErr) {
                console.warn('Part payments load failed:', ppErr.message);
                return [];
            }
        })();

        // Admin: one loan+customer+product-rate JOIN; customer path: lean loan SELECT (or cache)
        const loanPromise = hasRichLoan
            ? Promise.resolve(cachedLoan)
            : isAdmin
              ? db.query(
                    `SELECT
                        la.id, la.lead_id, la.loan_account_number,
                        la.application_status, la.user_id, la.principal_amount, la.approved_amount,
                        la.tenure_days, la.applied_interest_rate_daily, la.total_repayment_amount,
                        la.total_payable, la.disbursed_at, la.due_date,
                        ${Number(require('../../../config/loanTermsDefaults').getLoanTerms().roi_pct_daily)} AS product_default_interest_rate_daily,
                        up.full_name AS customer_full_name,
                        u.mobile AS customer_mobile,
                        u.email AS customer_email
                     FROM ${TABLES.LOAN_APPLICATIONS} la
                     LEFT JOIN ${TABLES.USERS} u ON u.id = la.user_id
                     LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = la.user_id
                     WHERE la.id = ?
                     LIMIT 1`,
                    [loanId]
                )
              : db.select(TABLES.LOAN_APPLICATIONS, LOAN_REPAY_COLUMNS, 'id = ?', [loanId]);

        const [loan, repayments, partPayments] = await Promise.all([
            loanPromise,
            db.selectAll(
                'tbl_repayments',
                REPAYMENT_LIST_COLUMNS,
                'loan_application_id = ?',
                [loanId],
                'ORDER BY emi_number ASC'
            ),
            partPaymentPromise,
        ]);

        if (!loan) {
            return res.status(404).json({ status: 0, message: 'Loan not found' });
        }

        const dailyRate = await resolveDailyRate(loan);
        const prepayment = buildPrepaymentInfo(loan, repayments || [], COMPANY_INFO(), dailyRate);
        const payload = buildRepaymentPayload(loan, repayments, {
            prepayment,
            partPayments: partPayments || [],
            customer: isAdmin
                ? {
                      fullName: loan.customer_full_name || null,
                      mobile: loan.customer_mobile || null,
                      email: loan.customer_email || null,
                  }
                : null,
        });

        return res.status(200).json({
            status: 1,
            data: payload,
        });
    } catch (error) {
        console.error('Get Repayment Details Error:', error);
        return res.status(500).json({ status: 0, message: 'Internal Server Error' });
    }
};

exports.submitRepayment = async (req, res) => {
    try {
        const { applicationId } = req.params;
        const { emiId, utr, amount } = req.body;
        const loanId = applicationId;

        console.log("Submit Repayment Body:", req.body);
        console.log("Submit Repayment File:", req.file);

        // Handle file upload (screenshot) - supports both multer and direct upload
        let screenshotPath = null;
        if (req.file) {
            screenshotPath = req.file.path;
        } else if (req.body.screenshotUrl) {
            screenshotPath = req.body.screenshotUrl;
        }

        // Flexible UTR Handling for non-technical/uneducated customers:
        // If UTR is missing, short, or incorrectly typed, accept it gracefully to allow screenshot proof submission.
        let finalUtr = utr ? String(utr).trim() : '';
        if (!finalUtr || finalUtr.length < 4) {
            finalUtr = finalUtr ? `ENTRY_${finalUtr}` : `PROOF_${Date.now()}`;
        }

        if (!screenshotPath) {
            return res.status(400).json({ status: 0, message: 'Payment screenshot is required' });
        }

        const updateData = {
            utr_number: finalUtr,
            screenshot_path: screenshotPath,
            status: 'under_review',
            payment_date: getDbTimestamp()
        };

        // If amount is provided (prepayment cases), update the amount in tbl_repayments
        if (amount) {
            updateData.amount = parseFloat(amount);
        }

        await db.update(
            'tbl_repayments',
            updateData,
            'id = ? AND loan_application_id = ?',
            [emiId, loanId]
        );

        // Clear cache for current user and admin (if applicable)
        const userId = req.user?.id || req.user?.userId;
        if (userId) await clearCache(userId);
        notifyApprovalsChanged();

        return res.status(200).json({ status: 1, message: 'Repayment submitted for review' });

    } catch (error) {
        console.error('Submit Repayment Error:', error);
        return res.status(500).json({ status: 0, message: 'Internal Server Error' });
    }
};

// ==========================================
// ADMIN METHODS
// ==========================================

exports.adminVerifyRepayment = async (req, res) => {
    try {
        const { repaymentId } = req.params;
        const { status, reason } = req.body; // status: 'paid' or 'pending' (if rejected)
        const adminId = req.user.id;

        if (!['paid', 'pending'].includes(status)) {
            return res.status(400).json({ status: 0, message: 'Invalid status' });
        }

        if (status === 'paid') {
            await verifyRepaymentPaid(repaymentId, adminId, { paymentMode: 'manual_verify' });
        } else {
            await db.update(
                'tbl_repayments',
                {
                    status: 'pending',
                    verified_at: getDbTimestamp(),
                    verified_by: adminId,
                    rejection_reason: reason || null,
                },
                'id = ?',
                [repaymentId]
            );

            const adminId_current = req.user?.id;
            if (adminId_current) await clearCache(adminId_current);

            const repayment_obj = await db.select('tbl_repayments', 'user_id', 'id = ?', [repaymentId]);
            if (repayment_obj?.user_id) await clearCache(repayment_obj.user_id);
        }
        notifyApprovalsChanged();

        return res.status(200).json({
            status: 1,
            message: `Repayment ${status === 'paid' ? 'approved' : 'rejected'} successfully`
        });

    } catch (error) {
        console.error('Admin Verify Repayment Error:', error);
        return res.status(500).json({ status: 0, message: 'Internal Server Error' });
    }
};

// ==========================================
// PREPAYMENT CALCULATION
// ==========================================

/**
 * Calculate prepayment/foreclosure amount
 * Interest is calculated only up to the prepayment date (pro-rata basis)
 * using the default ROI of the loan product.
 */
exports.calculatePrepayment = async (req, res) => {
    try {
        const { applicationId } = req.params;
        const { prepaymentDate } = req.body; // Optional: defaults to today
        const loanId = applicationId;

        // Fetch the loan application
        const loan = await db.select(
            'tbl_loan_applications',
            '*',
            'id = ?',
            [loanId]
        );

        if (!loan) {
            return res.status(404).json({ status: 0, message: 'Loan not found' });
        }

        // Only disbursed loans can be prepaid
        if (loan.application_status !== 'disbursed') {
            return res.status(400).json({
                status: 0,
                message: 'Prepayment is only applicable for disbursed loans'
            });
        }

        // Get principal amount
        const principal = parseFloat(loan.approved_amount || loan.principal_amount);

        // Get the daily interest rate (stored as percentage, e.g. 1 = 1% per day)
        let dailyRatePercent = parseFloat(loan.applied_interest_rate_daily || 0);

        // Fallback: CAM policy default ROI if not on the loan
        if (!dailyRatePercent) {
            try {
                const { getLoanTerms } = require('../../../config/loanTermsDefaults');
                dailyRatePercent = parseFloat(getLoanTerms().roi_pct_daily || 1);
            } catch (e) {
                dailyRatePercent = 1; // Default 1% per day
            }
        }

        // Calculate days from disbursement to prepayment date
        const disbursedAt = moment(loan.disbursed_at).startOf('day');
        const prepayDate = (prepaymentDate ? moment(prepaymentDate) : moment()).startOf('day');

        // Use 'day' granularity to allow prepayment on the same day as disbursement
        if (prepayDate.isBefore(disbursedAt, 'day')) {
            return res.status(400).json({
                status: 0,
                message: 'Prepayment date cannot be before disbursement date'
            });
        }

        const daysUsed = prepayDate.diff(disbursedAt, 'days') || 1; // Minimum 1 day
        const originalTenureDays = parseInt(loan.tenure_days) || 30;

        // Pro-rata interest calculation: interest only for days used
        const proRataInterest = Math.round((principal * dailyRatePercent * daysUsed) * 10) / 1000;

        // Full tenure interest (what would have been charged)
        const fullInterest = Math.round((principal * dailyRatePercent * originalTenureDays) * 10) / 1000;

        // Get already paid amounts
        const repayments = await db.selectAll(
            'tbl_repayments', 'status, amount',
            'loan_application_id = ?',
            [loanId]
        );
        const alreadyPaid = repayments
            .filter(r => r.status === 'paid')
            .reduce((sum, r) => sum + parseFloat(r.amount), 0);

        // Calculate outstanding principal (full principal minus any principal already paid)
        const outstandingPrincipal = principal - alreadyPaid; // If bullet loan, alreadyPaid is usually 0

        // Prepayment charges (configurable - currently 0 as per policy "Prepayment is allowed without charges")
        const prepaymentChargePercent = 0; // Can be made configurable
        const prepaymentCharge = Math.round((outstandingPrincipal * prepaymentChargePercent) * 10) / 1000;

        // Total prepayment amount
        const totalPrepaymentAmount = Math.max(0, outstandingPrincipal) + proRataInterest + prepaymentCharge;

        // Interest saved
        const interestSaved = fullInterest - proRataInterest;

        return res.status(200).json({
            status: 1,
            data: {
                loanId: loan.id,
                applicationNumber: customerFacingLoanRef(loan),
                principal: principal,
                outstandingPrincipal: Math.max(0, outstandingPrincipal),
                dailyInterestRate: dailyRatePercent,
                disbursedAt: disbursedAt.format('YYYY-MM-DD'),
                prepaymentDate: prepayDate.format('YYYY-MM-DD'),
                daysUsed: daysUsed,
                originalTenureDays: originalTenureDays,
                proRataInterest: proRataInterest,
                fullTenureInterest: fullInterest,
                interestSaved: interestSaved,
                prepaymentCharge: prepaymentCharge,
                prepaymentChargePercent: prepaymentChargePercent,
                alreadyPaid: alreadyPaid,
                totalPrepaymentAmount: totalPrepaymentAmount,
                breakdown: {
                    outstandingPrincipal: Math.max(0, outstandingPrincipal),
                    interestUpToDate: proRataInterest,
                    prepaymentCharge: prepaymentCharge,
                    total: totalPrepaymentAmount
                }
            }
        });

    } catch (error) {
        console.error('Calculate Prepayment Error:', error);
        return res.status(500).json({ status: 0, message: 'Internal Server Error' });
    }
};

// ==========================================
// COMPANY PAYMENT INFO (For customer repayment)
// ==========================================

/**
 * Returns Lendigo Microcare bank account details + UPI ID
 * so customers know where to send repayment.
 */
exports.getCompanyPaymentInfo = async (req, res) => {
    try {
        const paymentInfo = {
            bankName: process.env.COMPANY_BANK_NAME || 'UTKARSH SMALL FINANCE BANK LTD',
            accountName: process.env.COMPANY_ACCOUNT_NAME || 'LENDIGO MICROCARE FOUNDATION',
            accountNumber: process.env.COMPANY_ACCOUNT_NUMBER || '1612020000000462',
            ifscCode: process.env.COMPANY_IFSC_CODE || 'UTKS0001612',
            branchName: process.env.COMPANY_BRANCH_NAME || '',
            upiId: process.env.COMPANY_UPI_ID || 'akmef70147219@barodampay'
        };

        return res.status(200).json({ status: 1, data: paymentInfo });
    } catch (error) {
        console.error('Get Company Payment Info Error:', error);
        return res.status(500).json({ status: 0, message: 'Internal Server Error' });
    }
};
