/**
 * Centralized loan closure when all repayments are satisfied.
 */
const db = require('../../../../config/database');
const TABLES = require('../../../../config/tables');
const { APPLICATION_STATUS } = require('../../../../config/constants');
const { getDbTimestamp } = require('../../../../utils/common/helpers');
const { scheduleNocForClosedLoan } = require('./nocScheduleService');

/**
 * Close a disbursed loan when every EMI is paid or principal is fully recovered (foreclosure).
 * @returns {Promise<{ closed: boolean, reason?: string, alreadyClosed?: boolean, loanApplicationId?: number }>}
 */
async function tryCloseLoanIfFullyPaid(loanApplicationId, options = {}) {
  const loan = await db.select(
    TABLES.LOAN_APPLICATIONS,
    'id, user_id, application_status, lead_id, loan_account_number, approved_amount, principal_amount, noc_status',
    'id = ?',
    [loanApplicationId]
  );

  if (!loan) {
    return { closed: false, reason: 'not_found' };
  }

  if (
    loan.application_status === APPLICATION_STATUS.CLOSED ||
    loan.application_status === APPLICATION_STATUS.CLOSED_WITHOUT_FULL_PENALTY
  ) {
    return { closed: true, alreadyClosed: true, loanApplicationId };
  }

  if (loan.application_status !== APPLICATION_STATUS.DISBURSED) {
    return { closed: false, reason: 'not_disbursed' };
  }

  const allRepayments = await db.selectAll(
    TABLES.REPAYMENTS,
    'id, status, amount',
    'loan_application_id = ?',
    [loanApplicationId]
  );

  if (!allRepayments.length) {
    return { closed: false, reason: 'no_repayments' };
  }

  const paidRow = await db.query(
    `SELECT COALESCE(SUM(amount), 0) AS total_paid
     FROM ${TABLES.REPAYMENTS}
     WHERE loan_application_id = ? AND status = 'paid'`,
    [loanApplicationId]
  );

  const totalPaid = parseFloat(paidRow?.total_paid || 0);
  const principal = parseFloat(loan.approved_amount || loan.principal_amount || 0);
  const allPaidStatus = allRepayments.every((r) => r.status === 'paid');
  const isForeclosed = principal > 0 && totalPaid >= principal;

  if (!allPaidStatus && !isForeclosed) {
    return { closed: false, reason: 'pending_repayments' };
  }

  if (isForeclosed && !allPaidStatus) {
    await db.query(
      `UPDATE ${TABLES.REPAYMENTS}
       SET status = 'paid', paid_at = COALESCE(paid_at, NOW())
       WHERE loan_application_id = ? AND status != 'paid'`,
      [loanApplicationId]
    );
  }

  if (!options.skipCollectionSync) {
    await db.query(
      `UPDATE tbl_collection_ptp
       SET ptp_status = 'kept',
           remarks = CONCAT(COALESCE(remarks, ''), '\n[System]: Auto-resolved via payment'),
           updated_at = NOW()
       WHERE loan_application_id = ? AND ptp_status = 'pending'`,
      [loanApplicationId]
    );

    try {
      const collectionService = require('../../../collection/services/collectionService');
      await collectionService.syncFollowUpForLoan(loanApplicationId, {
        status: 'completed',
        remarkLine: options.remarkLine || 'Auto-resolved via payment',
      });
    } catch (err) {
      console.warn('[LoanClosure] Collection sync failed:', err.message);
    }
  }

  const closedAt = getDbTimestamp();
  const previousStatus = loan.application_status;

  await db.update(
    TABLES.LOAN_APPLICATIONS,
    {
      application_status: APPLICATION_STATUS.CLOSED,
      customer_status: APPLICATION_STATUS.CLOSED,
      internal_status: APPLICATION_STATUS.CLOSED,
      closed_at: closedAt,
      updated_at: closedAt,
    },
    'id = ?',
    [loanApplicationId]
  );

  const nocSchedule = await scheduleNocForClosedLoan(loanApplicationId, { closedAt });

  try {
    const statusAuditService = require('../journey/statusAuditService');
    await statusAuditService.logApplicationStatusChange({
      applicationId: loanApplicationId,
      previousStatus,
      newStatus: APPLICATION_STATUS.CLOSED,
      reason: options.reason || 'Loan fully repaid — auto-closed',
      metadata: { totalPaid, source: options.remarkLine || 'auto_close', nocScheduled: true },
    });
  } catch (auditErr) {
    console.warn('[LoanClosure] Status audit failed:', auditErr.message);
  }

  // Preclosure / full pay-off: attempt cancel of any open eNACH presentments (keep mandate).
  let enachCancel = null;
  try {
    const mandateService = require('../../../kyc/services/mandateService');
    enachCancel = await mandateService.cancelOpenPresentmentsForLoan(loanApplicationId, {
      adminId: options.adminId || null,
      reason: options.reason || 'Loan closed / preclosed — cancel pending eNACH presentments',
      source: 'preclosure_auto',
      autoLocalVoidOnUnsupported: true,
      confirmPastPresentmentDate: true,
    });
  } catch (cancelErr) {
    console.warn('[LoanClosure] eNACH presentment cancel failed:', cancelErr.message);
  }

  return {
    closed: true,
    loanApplicationId,
    nocScheduled: true,
    nocEligibleAt: nocSchedule.nocEligibleAt,
    totalPaid,
    enachPresentmentCancel: enachCancel,
  };
}

module.exports = {
  tryCloseLoanIfFullyPaid,
};
