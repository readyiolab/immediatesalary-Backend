/**
 * Penalty-only waiver closure ("Closed Without Full Penalty").
 * Waives late charge only; principal shortfalls use settlement_closed instead.
 */
const db = require('../../../config/database');
const TABLES = require('../../../config/tables');
const { APPLICATION_STATUS } = require('../../../config/constants');
const { getDbTimestamp } = require('../../../utils/common/helpers');
const collectionService = require('./collectionService');
const ledgerService = require('../../../services/finance/ledgerService');
const { scheduleNocForClosedLoan } = require('../../loan/services/closure/nocScheduleService');

const OPEN_WAIVER_STATUSES = ['pending_approval', 'approved'];
const ROUND2 = (v) => Math.round((Number(v) || 0) * 100) / 100;

const REPAYMENT_PAYMENT_MODES = {
  UPI: 'upi',
  BANK_TRANSFER: 'netbanking',
  NEFT: 'netbanking',
  CASH: 'manual',
  OTHER: 'manual',
};

function toRepaymentPaymentMode(mode) {
  const key = String(mode || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '_');
  return REPAYMENT_PAYMENT_MODES[key] || 'manual';
}

async function getOpenWaiver(loanApplicationId) {
  const [row] = await db.queryAll(
    `SELECT * FROM ${TABLES.PENALTY_WAIVERS}
     WHERE loan_application_id = ? AND status IN ('pending_approval', 'approved')
     ORDER BY id DESC
     LIMIT 1`,
    [loanApplicationId]
  );
  return row || null;
}

async function getWaiverById(waiverId) {
  const [row] = await db.queryAll(
    `SELECT pw.*,
            req.full_name AS requested_by_name,
            appr.full_name AS approved_by_name
     FROM ${TABLES.PENALTY_WAIVERS} pw
     LEFT JOIN ${TABLES.ADMINS} req ON req.id = pw.requested_by_admin
     LEFT JOIN ${TABLES.ADMINS} appr ON appr.id = pw.approved_by_admin
     WHERE pw.id = ?`,
    [waiverId]
  );
  return row || null;
}

async function listWaiversForLoan(loanApplicationId) {
  return db.queryAll(
    `SELECT pw.*,
            req.full_name AS requested_by_name,
            appr.full_name AS approved_by_name
     FROM ${TABLES.PENALTY_WAIVERS} pw
     LEFT JOIN ${TABLES.ADMINS} req ON req.id = pw.requested_by_admin
     LEFT JOIN ${TABLES.ADMINS} appr ON appr.id = pw.approved_by_admin
     WHERE pw.loan_application_id = ?
     ORDER BY pw.id DESC`,
    [loanApplicationId]
  );
}

async function getApprovedWaiver(loanApplicationId) {
  const [row] = await db.queryAll(
    `SELECT * FROM ${TABLES.PENALTY_WAIVERS}
     WHERE loan_application_id = ? AND status = 'approved'
     ORDER BY id DESC
     LIMIT 1`,
    [loanApplicationId]
  );
  return row || null;
}

/**
 * Snapshot live outstanding and validate penalty-only settlement amount.
 */
async function validateAgreedAmount(loanApplicationId, agreedSettlementAmount) {
  const details = await collectionService.getLoanSettlementDetails(loanApplicationId);
  const outstanding = ROUND2(details.totalOutstanding);
  const contractDue = ROUND2(
    details.partPaid > 0.001
      ? details.unpaidBeforeFine
      : details.principalOutstanding
  );
  const penaltyAmount = ROUND2(details.penaltyOutstanding);
  const agreed = ROUND2(agreedSettlementAmount);

  if (!(outstanding > 0)) {
    throw Object.assign(new Error('Nothing outstanding to settle on this loan'), { statusCode: 400 });
  }
  if (!(agreed > 0)) {
    throw Object.assign(new Error('Agreed settlement amount must be greater than zero'), { statusCode: 400 });
  }
  if (agreed + 0.01 < contractDue) {
    throw Object.assign(
      new Error(
        `Agreed amount (₹${agreed.toFixed(2)}) is below unpaid contract due (₹${contractDue.toFixed(2)}). ` +
          'Principal shortfalls must use the Settlement path, not a penalty waiver.'
      ),
      { statusCode: 400, code: 'PRINCIPAL_SHORTFALL' }
    );
  }
  if (agreed > outstanding + 0.01) {
    throw Object.assign(
      new Error(`Agreed amount cannot exceed total outstanding (₹${outstanding.toFixed(2)})`),
      { statusCode: 400 }
    );
  }

  const waiverAmount = ROUND2(outstanding - agreed);
  if (waiverAmount > penaltyAmount + 0.01) {
    throw Object.assign(
      new Error(
        `Waiver (₹${waiverAmount.toFixed(2)}) exceeds accumulated late charge (₹${penaltyAmount.toFixed(2)}).`
      ),
      { statusCode: 400, code: 'WAIVER_EXCEEDS_PENALTY' }
    );
  }

  return {
    details,
    outstanding,
    contractDue,
    penaltyAmount,
    agreed,
    waiverAmount,
  };
}

async function requestPenaltyWaiver({
  loanApplicationId,
  adminId,
  agreedSettlementAmount,
  reason,
  approvalReference = null,
  approvalProofUrl = null,
}) {
  const loan = await db.select(
    TABLES.LOAN_APPLICATIONS,
    'id, user_id, application_status',
    'id = ?',
    [loanApplicationId]
  );
  if (!loan) throw Object.assign(new Error('Loan application not found'), { statusCode: 404 });
  if (loan.application_status !== APPLICATION_STATUS.DISBURSED) {
    throw Object.assign(new Error('Penalty waiver is only available for disbursed loans'), { statusCode: 400 });
  }

  const open = await getOpenWaiver(loanApplicationId);
  if (open) {
    throw Object.assign(
      new Error('This loan already has an open penalty waiver request'),
      { statusCode: 409, code: 'DUPLICATE_WAIVER' }
    );
  }

  const reasonText = String(reason || '').trim();
  if (!reasonText) {
    throw Object.assign(new Error('Waiver reason is required'), { statusCode: 400 });
  }

  const proofUrl = String(approvalProofUrl || '').trim();
  if (!proofUrl) {
    throw Object.assign(
      new Error('Approval screenshot is required (e.g. WhatsApp approval from management)'),
      { statusCode: 400, code: 'APPROVAL_PROOF_REQUIRED' }
    );
  }

  const validated = await validateAgreedAmount(loanApplicationId, agreedSettlementAmount);

  const insertRow = {
    loan_application_id: loanApplicationId,
    user_id: loan.user_id,
    outstanding_amount: validated.outstanding,
    contract_due: validated.contractDue,
    penalty_amount: validated.penaltyAmount,
    agreed_settlement_amount: validated.agreed,
    amount_received: 0,
    waiver_amount: validated.waiverAmount,
    reason: reasonText,
    approval_reference: approvalReference ? String(approvalReference).trim().slice(0, 255) : null,
    approval_proof_url: proofUrl.slice(0, 500),
    status: 'pending_approval',
    requested_by_admin: adminId,
  };

  let result;
  try {
    result = await db.insert(TABLES.PENALTY_WAIVERS, insertRow);
  } catch (insErr) {
    if (String(insErr.message || '').includes('approval_proof_url')) {
      delete insertRow.approval_proof_url;
      result = await db.insert(TABLES.PENALTY_WAIVERS, insertRow);
    } else {
      throw insErr;
    }
  }

  try {
    const statusAuditService = require('../../loan/services/journey/statusAuditService');
    await statusAuditService.logApplicationStatusChange({
      applicationId: loanApplicationId,
      previousStatus: loan.application_status,
      newStatus: loan.application_status,
      adminId,
      userId: loan.user_id,
      reason: `Penalty waiver requested (agreed ₹${validated.agreed.toFixed(2)}, waive ₹${validated.waiverAmount.toFixed(2)})`,
      metadata: {
        workflow_action: 'penalty_waiver_requested',
        waiverId: result.insertId,
        agreedSettlementAmount: validated.agreed,
        waiverAmount: validated.waiverAmount,
        outstandingAmount: validated.outstanding,
        contractDue: validated.contractDue,
        penaltyAmount: validated.penaltyAmount,
      },
    });
  } catch (auditErr) {
    console.warn('[PenaltyWaiver] request audit failed:', auditErr.message);
  }

  return {
    id: result.insertId,
    status: 'pending_approval',
    outstandingAmount: validated.outstanding,
    contractDue: validated.contractDue,
    penaltyAmount: validated.penaltyAmount,
    agreedSettlementAmount: validated.agreed,
    waiverAmount: validated.waiverAmount,
    approvalProofUrl: proofUrl,
  };
}

async function actionPenaltyWaiver(waiverId, adminId, action, remarks = null, roleCode = null) {
  if (!['approved', 'rejected'].includes(action)) {
    throw Object.assign(new Error('Action must be approved or rejected'), { statusCode: 400 });
  }

  const waiver = await getWaiverById(waiverId);
  if (!waiver) throw Object.assign(new Error('Penalty waiver not found'), { statusCode: 404 });
  if (waiver.status !== 'pending_approval') {
    throw Object.assign(new Error('Only pending waiver requests can be approved or rejected'), { statusCode: 400 });
  }
  // Super Admin may self-approve (single-operator shops). Other checkers stay maker-checker.
  const normalizedRole = String(roleCode || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_');
  const allowSelfApprove = normalizedRole === 'super_admin';
  if (!allowSelfApprove && Number(waiver.requested_by_admin) === Number(adminId)) {
    throw Object.assign(
      new Error('You cannot approve or reject a penalty waiver you created (maker-checker)'),
      { statusCode: 403 }
    );
  }

  const now = getDbTimestamp();
  await db.update(
    TABLES.PENALTY_WAIVERS,
    {
      status: action,
      approved_by_admin: adminId,
      approval_remarks: remarks ? String(remarks).trim() : null,
      action_taken_at: now,
      updated_at: now,
    },
    'id = ?',
    [waiverId]
  );

  try {
    const statusAuditService = require('../../loan/services/journey/statusAuditService');
    await statusAuditService.logApplicationStatusChange({
      applicationId: waiver.loan_application_id,
      previousStatus: APPLICATION_STATUS.DISBURSED,
      newStatus: APPLICATION_STATUS.DISBURSED,
      adminId,
      userId: waiver.user_id,
      reason: `Penalty waiver ${action}`,
      metadata: {
        workflow_action: `penalty_waiver_${action}`,
        waiverId,
        remarks: remarks || null,
      },
    });
  } catch (auditErr) {
    console.warn('[PenaltyWaiver] action audit failed:', auditErr.message);
  }

  return { success: true, action, id: waiverId };
}

/**
 * Apply approved cash toward a penalty waiver. Closes the loan when cash covers the agreed amount.
 */
async function applyPenaltyWaiverPayment(waiverId, {
  amountPaid,
  paymentMode,
  adminId,
  referenceNo = null,
  collectionDate = null,
}) {
  const waiver = await getWaiverById(waiverId);
  if (!waiver) throw Object.assign(new Error('Penalty waiver not found'), { statusCode: 404 });
  if (waiver.status !== 'approved') {
    throw Object.assign(new Error('Penalty waiver is not approved for payment'), { statusCode: 400 });
  }

  const cash = ROUND2(amountPaid);
  if (!(cash > 0)) {
    throw Object.assign(new Error('Payment amount must be greater than zero'), { statusCode: 400 });
  }

  const previouslyReceived = ROUND2(waiver.amount_received);
  const agreed = ROUND2(waiver.agreed_settlement_amount);
  const remainingAgreed = ROUND2(Math.max(0, agreed - previouslyReceived));
  const newReceived = ROUND2(previouslyReceived + cash);
  const loanId = waiver.loan_application_id;
  const userId = waiver.user_id;
  const now = getDbTimestamp();

  // Partial receipts stay open until the agreed settlement is fully paid.
  if (newReceived + 0.01 < agreed) {
    await db.update(
      TABLES.PENALTY_WAIVERS,
      {
        amount_received: newReceived,
        updated_at: now,
      },
      'id = ? AND status = ?',
      [waiverId, 'approved']
    );

    // Record cash against the loan as a part payment so outstanding drops.
    await require('../../loan/services/repayment/partPaymentService').recordPartPayment(
      loanId,
      adminId,
      {
        amount: cash,
        paymentDate: collectionDate || getDbTimestamp().slice(0, 10),
        paymentMode: paymentMode || 'OTHER',
        referenceNo: referenceNo || `PW-${waiverId}`,
        remarks: `Partial payment toward penalty waiver #${waiverId}`,
      }
    );

    return {
      closed: false,
      waiverId,
      amountReceived: newReceived,
      remainingAgreed: ROUND2(agreed - newReceived),
      message: 'Partial payment recorded; loan remains open until the approved settlement is fully paid',
    };
  }

  const waiverAmount = ROUND2(waiver.waiver_amount);
  const outstandingAtClose = ROUND2(waiver.outstanding_amount);
  // Prior partials already credited Loan_Receivable via PART_PAYMENT.
  const receivableToClear = ROUND2(Math.max(0, outstandingAtClose - previouslyReceived));
  const cashDebit = ROUND2(Math.min(cash, Math.max(0, receivableToClear - waiverAmount)));
  const waiverDebit = ROUND2(Math.min(waiverAmount, Math.max(0, receivableToClear - cashDebit)));
  const receivableCredit = ROUND2(cashDebit + waiverDebit);

  const loanBefore = await db.select(
    TABLES.LOAN_APPLICATIONS,
    'application_status',
    'id = ?',
    [loanId]
  );

  const connection = await db.beginTransaction();
  try {
    await connection.execute(
      `UPDATE ${TABLES.PENALTY_WAIVERS}
       SET amount_received = ?,
           status = 'closed',
           closed_at = ?,
           updated_at = ?
       WHERE id = ? AND status = 'approved'`,
      [ROUND2(Math.max(newReceived, agreed)), now, now, waiverId]
    );

    await connection.execute(
      `UPDATE tbl_collection_ptp
       SET ptp_status = 'kept',
           remarks = CONCAT(COALESCE(remarks, ''), '\n[System]: Auto-resolved via penalty waiver closure'),
           updated_at = NOW()
       WHERE loan_application_id = ? AND ptp_status = 'pending'`,
      [loanId]
    );

    await collectionService.syncFollowUpForLoan(
      loanId,
      { status: 'completed', adminId: null, remarkLine: 'Auto-resolved via penalty waiver closure' },
      (sql, params) => connection.execute(sql, params)
    );

    const repaymentMode = toRepaymentPaymentMode(paymentMode);
    await connection.execute(
      `UPDATE \`${TABLES.REPAYMENTS}\`
       SET status = 'paid',
           paid_at = COALESCE(paid_at, ?),
           payment_mode = COALESCE(payment_mode, ?)
       WHERE loan_application_id = ? AND status IN ('pending', 'under_review')`,
      [now, repaymentMode, loanId]
    );

    await connection.execute(
      `UPDATE \`${TABLES.LOAN_APPLICATIONS}\`
       SET status_updated_at = IF(application_status <=> ?, status_updated_at, NOW()),
           application_status = ?,
           customer_status = 'closed',
           internal_status = 'closed',
           closed_at = ?,
           updated_at = ?
       WHERE id = ?`,
      [
        APPLICATION_STATUS.CLOSED_WITHOUT_FULL_PENALTY,
        APPLICATION_STATUS.CLOSED_WITHOUT_FULL_PENALTY,
        now,
        now,
        loanId,
      ]
    );

    await db.commit(connection);
  } catch (err) {
    await db.rollback(connection);
    throw err;
  }

  // Ledger outside the DB transaction (same pattern as settlement).
  if (receivableCredit > 0.009) {
    await ledgerService.postBalancedEntry({
      transactionId: `PWAIVER-${waiverId}-${Date.now()}`,
      loanId,
      userId,
      entryType: 'PENALTY_WAIVER',
      adminId,
      postings: [
        ...(cashDebit > 0.009
          ? [{
              accountName: 'Cash_At_Bank',
              accountType: 'asset',
              debit: cashDebit,
              description: `Penalty waiver closure payment #${waiverId}`,
            }]
          : []),
        ...(waiverDebit > 0.009
          ? [{
              accountName: 'Interest_Waiver_Expense',
              accountType: 'expense',
              debit: waiverDebit,
              description: `Late charge waived on penalty waiver #${waiverId}`,
            }]
          : []),
        {
          accountName: 'Loan_Receivable',
          accountType: 'asset',
          credit: receivableCredit,
          description: 'Loan balance cleared via penalty waiver closure',
        },
      ],
    }).catch((err) => console.error('[PenaltyWaiver] ledger failed:', err.message));
  }

  const nocSchedule = await scheduleNocForClosedLoan(loanId, { closedAt: now });

  try {
    const statusAuditService = require('../../loan/services/journey/statusAuditService');
    await statusAuditService.logApplicationStatusChange({
      applicationId: loanId,
      previousStatus: loanBefore?.application_status || APPLICATION_STATUS.DISBURSED,
      newStatus: APPLICATION_STATUS.CLOSED_WITHOUT_FULL_PENALTY,
      adminId,
      userId,
      reason: 'Closed without full penalty after approved waiver payment',
      metadata: {
        workflow_action: 'penalty_waiver_closed',
        waiverId,
        amountReceived: ROUND2(Math.max(newReceived, agreed)),
        waiverAmount,
        nocScheduled: nocSchedule?.scheduled || false,
      },
    });
  } catch (auditErr) {
    console.warn('[PenaltyWaiver] close audit failed:', auditErr.message);
  }

  return {
    closed: true,
    waiverId,
    amountReceived: ROUND2(Math.max(newReceived, agreed)),
    waiverAmount,
    nocScheduled: nocSchedule?.scheduled || false,
    nocEligibleAt: nocSchedule?.nocEligibleAt || null,
    message: 'Loan closed without full penalty',
  };
}

/**
 * Account 360 computed posture for the seven display labels.
 */
function computeClosurePosture({
  applicationStatus,
  hasPartPayments = false,
  waiver = null,
  hasOpenSettlement = false,
}) {
  const status = String(applicationStatus || '').toLowerCase();
  if (status === APPLICATION_STATUS.CLOSED_WITHOUT_FULL_PENALTY) {
    return 'Closed Without Full Penalty';
  }
  if (status === APPLICATION_STATUS.CLOSED) {
    return 'Closed – Full Payment';
  }
  if (status === APPLICATION_STATUS.SETTLEMENT_CLOSED) {
    return 'Settlement Closed';
  }
  if (waiver?.status === 'pending_approval') {
    return 'Waiver Pending Approval';
  }
  if (waiver?.status === 'approved') {
    return 'Settlement Approved – Payment Pending';
  }
  if (hasOpenSettlement) {
    return 'Settlement Pending Approval';
  }
  if (hasPartPayments) {
    return 'Partially Paid';
  }
  if (status === APPLICATION_STATUS.DISBURSED || status === APPLICATION_STATUS.DEFAULTED) {
    return 'Active';
  }
  return null;
}

module.exports = {
  OPEN_WAIVER_STATUSES,
  getOpenWaiver,
  getWaiverById,
  getApprovedWaiver,
  listWaiversForLoan,
  validateAgreedAmount,
  requestPenaltyWaiver,
  actionPenaltyWaiver,
  applyPenaltyWaiverPayment,
  computeClosurePosture,
};
