const db = require('../../../../config/database');
const { getDbTimestamp } = require('../../../../utils/common/helpers');
const ledgerService = require('../../../../services/finance/ledgerService');
const eventService = require('../../../../services/audit/eventService');
const loanClosureService = require('../closure/loanClosureService');
const { clearCache } = require('../../../../middleware/cacheMiddleware');

const normalizeUtr = (value) => {
    const utr = String(value || '').trim().toUpperCase();
    if (!utr || utr.startsWith('ENTRY_') || utr.startsWith('PROOF_')) return '';
    return utr;
};

const assertUtrNotUsed = async (utrNumber, excludeRepaymentId = null) => {
    const normalized = normalizeUtr(utrNumber);
    if (!normalized || normalized.length < 5) return normalized;

    const params = [normalized];
    let sql = "SELECT id, status FROM tbl_repayments WHERE UPPER(TRIM(utr_number)) = ? AND status = 'paid'";
    if (excludeRepaymentId) {
        sql += ' AND id != ?';
        params.push(excludeRepaymentId);
    }

    const [existing] = await db.queryAll(sql, params);
    if (existing) {
        throw new Error(`UTR already used for repayment #${existing.id}`);
    }

    return normalized;
};

/**
 * Approve a repayment — same ledger, events, and loan-closure path as admin verify.
 */
const verifyRepaymentPaid = async (repaymentId, adminId, options = {}) => {
    const { utrNumber, paymentMode = 'reconciliation', paymentDate } = options;

    const repayment = await db.select('tbl_repayments', '*', 'id = ?', [repaymentId]);
    if (!repayment) {
        throw new Error('Repayment not found');
    }

    if (!['pending', 'under_review', 'overdue'].includes(repayment.status)) {
        throw new Error(`Repayment #${repaymentId} is already ${repayment.status}`);
    }

    const preUpdate = {
        status: 'paid',
        verified_at: getDbTimestamp(),
        verified_by: adminId,
        paid_at: getDbTimestamp(),
        rejection_reason: null,
        payment_date: paymentDate || repayment.payment_date || getDbTimestamp(),
        payment_mode: paymentMode || repayment.payment_mode || 'reconciliation',
    };

    if (options.penaltyAmount !== undefined) {
        preUpdate.penalty_component = Number(options.penaltyAmount) || 0;
    }

    if (utrNumber) {
        const normalizedUtr = await assertUtrNotUsed(utrNumber, repaymentId);
        if (normalizedUtr) preUpdate.utr_number = normalizedUtr;
    }

    await db.update('tbl_repayments', preUpdate, 'id = ?', [repaymentId]);

    const updatedRepayment = await db.select('tbl_repayments', '*', 'id = ?', [repaymentId]);
    const loan = await db.select('tbl_loan_applications', '*', 'id = ?', [updatedRepayment.loan_application_id]);

    let principalComponent = parseFloat(updatedRepayment.amount);
    let interestComponent = 0;
    const penaltyComponent = parseFloat(updatedRepayment.penalty_component || 0);

    const otherPaid = await db.query(`
        SELECT COALESCE(SUM(amount), 0) as total 
        FROM tbl_repayments 
        WHERE loan_application_id = ? AND status = 'paid' AND id != ?
    `, [loan.id, repaymentId]);

    const principalLimit = parseFloat(loan.approved_amount || loan.principal_amount);
    const paidPrincipalBefore = parseFloat(otherPaid?.[0]?.total || 0);
    const remainingPrincipal = Math.max(0, principalLimit - paidPrincipalBefore);

    if (principalComponent > remainingPrincipal) {
        interestComponent = principalComponent - remainingPrincipal;
        principalComponent = remainingPrincipal;
    }

    const totalCashReceived = Number(updatedRepayment.amount) + penaltyComponent;

    await ledgerService.postBalancedEntry({
        transactionId: `REPAY-PROOF-${repaymentId}-${Date.now()}`,
        loanId: updatedRepayment.loan_application_id,
        userId: updatedRepayment.user_id,
        entryType: 'REPAYMENT',
        adminId,
        postings: [
            {
                accountName: 'Cash_At_Bank',
                accountType: 'asset',
                debit: totalCashReceived,
                description: `Repayment proof verified for EMI #${updatedRepayment.emi_number}`,
            },
            {
                accountName: 'Loan_Receivable',
                accountType: 'asset',
                credit: principalComponent,
                description: `Principal repayment portion via ${updatedRepayment.utr_number || 'manual'}`,
            },
            ...(interestComponent > 0
                ? [{
                    accountName: 'Interest_Income',
                    accountType: 'revenue',
                    credit: interestComponent,
                    description: 'Interest income portion from repayment/prepayment',
                }]
                : []),
            ...(penaltyComponent > 0
                ? [{
                    accountName: 'Interest_Receivable',
                    accountType: 'asset',
                    credit: penaltyComponent,
                    description: `Overdue late penalty collected for EMI #${updatedRepayment.emi_number}`,
                }]
                : []),
        ],
    });

    await eventService.recordEvent({
        eventType: 'REPAYMENT_VERIFIED',
        targetTable: 'tbl_repayments',
        targetId: repaymentId,
        userId: updatedRepayment.user_id,
        adminId,
        payload: {
            repaymentId,
            amount: updatedRepayment.amount,
            utr: updatedRepayment.utr_number,
            emiNumber: updatedRepayment.emi_number,
            source: paymentMode,
        },
    });

    // Customer payment protection: flag duplicate debit risk if EBDR presentment was outstanding
    try {
        const enachCollectionAlertService = require('../../../kyc/services/enachCollectionAlertService');
        await enachCollectionAlertService.checkPayAfterPresentment(repaymentId, {
            adminId,
            source: paymentMode,
            amount: Number(updatedRepayment.amount || 0) + Number(updatedRepayment.penalty_component || 0),
        });
    } catch (alertErr) {
        console.warn('[RepaymentVerify] eNACH duplicate alert check failed:', alertErr.message);
    }

    // If this pay-off was not via eNACH settle, try cancel this EMI's presentment (mandate kept)
    if (String(paymentMode || '') !== 'easebuzz_enach') {
        try {
            const mandateService = require('../../../kyc/services/mandateService');
            const txn = String(updatedRepayment.transaction_id || '');
            if (txn.startsWith('EBDR') && !txn.includes('_CANCELLED')) {
                await mandateService.cancelPresentment(repaymentId, {
                    adminId,
                    reason: `EMI paid via ${paymentMode || 'manual'} — cancel pending presentment`,
                    source: 'payment_after_presentment',
                    autoLocalVoidOnUnsupported: true,
                    confirmPastPresentmentDate: true,
                });
            }
        } catch (cancelErr) {
            console.warn('[RepaymentVerify] eNACH presentment cancel failed:', cancelErr.message);
        }
    }

    await loanClosureService.tryCloseLoanIfFullyPaid(updatedRepayment.loan_application_id, {
        adminId,
        remarkLine: `Auto-resolved via ${paymentMode || 'payment'}`,
    });

    const collectionService = require('../../../collection/services/collectionService');
    await collectionService.resolvePendingPtpsForLoan(updatedRepayment.loan_application_id, {
        reason: 'Auto-resolved via verified EMI payment',
    }).catch((err) => console.error('[RepaymentVerify] PTP resolve failed:', err.message));

    if (adminId) await clearCache(adminId);
    if (updatedRepayment.user_id) await clearCache(updatedRepayment.user_id);
    await clearCache('analytics_shared');

    return updatedRepayment;
};

module.exports = {
    normalizeUtr,
    assertUtrNotUsed,
    verifyRepaymentPaid,
};
