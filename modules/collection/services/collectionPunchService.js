const db = require('../../../config/database');
const TABLES = require('../../../config/tables');
const { APPLICATION_STATUS } = require('../../../config/constants');
const { getDbDate, getDbTimestamp } = require('../../../utils/common/helpers');
const { publicLoanRef } = require('../../../utils/identity/customerIdentity');
const collectionService = require('./collectionService');
const loanClosureService = require('../../loan/services/closure/loanClosureService');
const partPaymentService = require('../../loan/services/repayment/partPaymentService');
const ledgerService = require('../../../services/finance/ledgerService');
const eventService = require('../../../services/audit/eventService');
const { clearCache } = require('../../../middleware/cacheMiddleware');
const {
  computeEarlySettlementTillToday,
  computeBalanceAfterPartPayments,
  computePayableAsOfToday,
  resolveDailyRatePercent,
} = require('../../admin/services/account-360/earlySettlementUtils');
const {
  getCollectionPaymentPolicy,
  adminHasPaymentDatesBlocked,
  computeBackdateDays,
  requiresElevatedApproval,
} = require('./collectionPaymentPolicy');

const COLLECTION_TYPES = new Set([
  'full_payment',
  'part_payment',
  'settlement',
  'prepayment',
  'penalty_waiver_close',
]);
const penaltyWaiverService = require('./penaltyWaiverService');

// Returning an EMI to pending must not drop a customer-uploaded proof out of verification
const KEEP_CUSTOMER_PROOF_WHERE =
  "id = ? AND status = ? AND (screenshot_path IS NULL OR screenshot_path = '')";
const PAYMENT_MODES = new Set(['UPI', 'BANK_TRANSFER', 'CASH', 'NEFT', 'OTHER']);

async function clearReportingCaches() {
  await Promise.all([
    clearCache('analytics_shared').catch(() => {}),
    clearCache('admin_shared').catch(() => {}),
    clearCache('collection_shared').catch(() => {}),
  ]);
}

const num = (v) => {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : 0;
};

function normalizePaymentMode(mode) {
  const normalized = String(mode || 'BANK_TRANSFER').trim().toUpperCase().replace(/\s+/g, '_');
  return PAYMENT_MODES.has(normalized) ? normalized : 'OTHER';
}

const REPAYMENT_PAYMENT_MODES = {
  UPI: 'upi',
  BANK_TRANSFER: 'netbanking',
  NEFT: 'netbanking',
  CASH: 'manual',
  OTHER: 'manual',
};

function toRepaymentPaymentMode(mode) {
  return REPAYMENT_PAYMENT_MODES[normalizePaymentMode(mode)] || 'manual';
}

function normalizeCollectionType(type) {
  const normalized = String(type || 'full_payment').trim().toLowerCase();
  return COLLECTION_TYPES.has(normalized) ? normalized : 'full_payment';
}

function isValidDateString(value) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(String(value))) return false;
  const d = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

function toDateString(value) {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10);
  }
  const date = String(value || '').slice(0, 10);
  return isValidDateString(date) ? date : null;
}

function daysBetweenDateStrings(startDate, endDate) {
  const start = toDateString(startDate);
  const end = toDateString(endDate);
  if (!start || !end) return null;
  return Math.floor(
    (Date.parse(`${end}T00:00:00.000Z`) - Date.parse(`${start}T00:00:00.000Z`)) / 86400000
  );
}

function resolvePaymentTimestamps(collectionDate) {
  const paymentDate = toDateString(collectionDate) || getDbDate();
  const today = getDbDate();
  const historical = paymentDate < today;
  return {
    paymentDate,
    paidAt: historical ? `${paymentDate} 00:00:00` : getDbTimestamp(),
    historical,
  };
}

async function assertValidCollectionDate(date, { disbursedAt = null, datesBlocked = false, policy = null } = {}) {
  if (!date || !isValidDateString(date)) {
    throw new Error('Collection / payment date is required (YYYY-MM-DD)');
  }
  const today = getDbDate();
  if (date > today) {
    throw new Error('Payment date cannot be in the future');
  }
  if (datesBlocked && date !== today) {
    throw new Error('Your role cannot enter a backdated payment date');
  }
  const disbursed = toDateString(disbursedAt);
  if (disbursed && date < disbursed) {
    throw new Error(`Payment date cannot be before disbursement date (${disbursed})`);
  }
  const cfg = policy || (await getCollectionPaymentPolicy());
  const backdateDays = computeBackdateDays(date, today);
  if (backdateDays > cfg.hardBackdateDays) {
    throw new Error(
      `Payment date cannot be more than ${cfg.hardBackdateDays} days in the past`
    );
  }
  return { today, backdateDays, policy: cfg };
}

async function assertUniqueReferenceNo(referenceNo, loanApplicationId, { excludePunchId = null } = {}) {
  const ref = String(referenceNo || '').trim();
  if (!ref) return;

  const punchParams = [loanApplicationId, ref];
  let punchSql = `
    SELECT id, status FROM ${TABLES.COLLECTION_PUNCHES}
    WHERE loan_application_id = ?
      AND reference_no = ?
      AND status IN ('pending_approval', 'approved')`;
  if (excludePunchId) {
    punchSql += ' AND id != ?';
    punchParams.push(excludePunchId);
  }
  punchSql += ' LIMIT 1';
  const existingPunch = await db.query(punchSql, punchParams).catch(() => null);
  if (existingPunch) {
    throw new Error(
      `Duplicate reference / UTR already used on collection punch #${existingPunch.id} (${existingPunch.status})`
    );
  }

  const existingPart = await db.query(
    `SELECT id FROM tbl_part_payments
     WHERE loan_application_id = ?
       AND reference_no = ?
       AND status IN ('recorded', 'allocated')
     LIMIT 1`,
    [loanApplicationId, ref]
  ).catch(() => null);
  if (existingPart) {
    throw new Error(`Duplicate reference / UTR already used on part payment #${existingPart.id}`);
  }
}

async function getApprovedSettlement(loanApplicationId) {
  return db.query(
    `SELECT id, proposed_settlement_amount, original_due_amount, status
     FROM tbl_settlement_requests
     WHERE loan_application_id = ? AND status = 'approved'
     ORDER BY id DESC
     LIMIT 1`,
    [loanApplicationId]
  );
}

async function getPrefill(loanApplicationId, asOfDate = getDbDate(), options = {}) {
  const today = getDbDate();
  const requestedDate = asOfDate == null || asOfDate === '' ? today : String(asOfDate).slice(0, 10);
  if (!isValidDateString(requestedDate)) throw new Error('Invalid collection date');

  const loan = await db.query(
    `SELECT la.id, la.lead_id, la.loan_account_number, la.application_status, la.user_id,
            la.approved_amount, la.principal_amount, la.disbursed_at,
            la.applied_interest_rate_daily,
            up.full_name AS borrower_name,
            COALESCE(u.mobile, up.mobile) AS mobile
     FROM ${TABLES.LOAN_APPLICATIONS} la
     LEFT JOIN ${TABLES.USERS} u ON u.id = la.user_id
     LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = la.user_id
     WHERE la.id = ?`,
    [loanApplicationId]
  );
  if (!loan) throw new Error('Loan application not found');
  if (loan.application_status !== APPLICATION_STATUS.DISBURSED) {
    throw new Error('Collection punch is only available for disbursed loans');
  }

  const datesBlocked = options.adminId
    ? await adminHasPaymentDatesBlocked(options.adminId)
    : Boolean(options.datesBlocked);
  const policy = await getCollectionPaymentPolicy();
  await assertValidCollectionDate(requestedDate, {
    disbursedAt: loan.disbursed_at,
    datesBlocked,
    policy,
  });
  const asOfDateResolved = requestedDate;

  const pendingRep = await db.query(
    `SELECT id, amount, COALESCE(penalty_component, 0) AS penalty_component, status, due_date,
            utr_number, screenshot_path, payment_date,
            DATEDIFF(?, due_date) AS days_overdue
     FROM ${TABLES.REPAYMENTS}
     WHERE loan_application_id = ? AND status IN ('pending', 'under_review')
     ORDER BY due_date ASC, id ASC
     LIMIT 1`,
    [asOfDateResolved, loanApplicationId]
  );
  if (!pendingRep) throw new Error('No pending repayment found for this loan');

  const pendingPunchRows = await db.queryAll(
    `SELECT cp.id, cp.collected_amount, cp.reference_amount, cp.collection_type, cp.payment_mode,
            cp.reference_no, cp.proof_url, cp.collection_date, cp.remarks, cp.requested_by,
            cp.requested_at, req.full_name AS requested_by_name
     FROM ${TABLES.COLLECTION_PUNCHES} cp
     LEFT JOIN ${TABLES.ADMINS} req ON req.id = cp.requested_by
     WHERE cp.loan_application_id = ? AND cp.status = 'pending_approval'
     ORDER BY cp.requested_at ASC, cp.id ASC`,
    [loanApplicationId]
  ).catch(() => []);

  const settlement = await collectionService.getLoanSettlementDetails(loanApplicationId);
  const daysOverdue = Math.max(0, Number(pendingRep.days_overdue || 0));
  const storedPenalty = num(pendingRep.penalty_component);
  const realTimePenalty = daysOverdue > 0
    ? collectionService.calculatePenalty(pendingRep.amount, daysOverdue)
    : 0;
  const totalOutstanding = num(settlement.totalOutstanding);
  const approvedSettlement = await getApprovedSettlement(loanApplicationId);
  const approvedPenaltyWaiver = await penaltyWaiverService.getApprovedWaiver(loanApplicationId);

  const partPayments = await db.queryAll(
    `SELECT amount, payment_date, allocated_amount
     FROM tbl_part_payments
     WHERE loan_application_id = ? AND status IN ('recorded', 'allocated')`,
    [loanApplicationId]
  ).catch(() => []);
  const prepaidTotal = Math.round(
    (partPayments || []).reduce((sum, row) => sum + num(row.amount), 0) * 100
  ) / 100;

  const paidAgg = await db.query(
    `SELECT
        COALESCE(SUM(CASE WHEN status = 'paid' THEN amount + COALESCE(penalty_component, 0) ELSE 0 END), 0) AS paid_amount,
        COALESCE(SUM(COALESCE(penalty_component, 0)), 0) AS total_penalty,
        MAX(CASE WHEN status = 'paid' THEN paid_at ELSE NULL END) AS last_paid_at
     FROM ${TABLES.REPAYMENTS}
     WHERE loan_application_id = ?`,
    [loanApplicationId]
  );
  const early = computeEarlySettlementTillToday({
    principal: num(loan.approved_amount || loan.principal_amount),
    dailyRatePercent: resolveDailyRatePercent(loan),
    disbursedAt: loan.disbursed_at,
    paidAmount: num(paidAgg?.paid_amount),
    totalPenalty: num(paidAgg?.total_penalty),
    asOfDate: asOfDateResolved,
    applicationStatus: loan.application_status,
    lastPaidAt: paidAgg?.last_paid_at || null,
  });
  const unpaidReps = await db.queryAll(
    `SELECT amount, COALESCE(penalty_component, 0) AS penalty_component, due_date, status
     FROM ${TABLES.REPAYMENTS}
     WHERE loan_application_id = ? AND status IN ('pending', 'under_review')`,
    [loanApplicationId]
  );
  const isHistoricalCollection = asOfDateResolved < today;
  const pricingRepayments = isHistoricalCollection
    ? unpaidReps.map((repayment) => ({ ...repayment, penalty_component: 0 }))
    : unpaidReps;
  const payableToday = computePayableAsOfToday({
    earlySettlementAmount: early.earlySettlementAmount,
    repayments: pricingRepayments,
    partPayments,
    asOfDate: asOfDateResolved,
  });
  const amountPayableAsOfToday = num(payableToday.amount);
  const balance = payableToday.balance;
  const backdateDays = computeBackdateDays(asOfDateResolved, today);
  const disbursedDate = toDateString(loan.disbursed_at);
  const emiPenalty = isHistoricalCollection
    ? realTimePenalty
    : Math.max(storedPenalty, realTimePenalty);
  const emiFace = num(pendingRep.amount) + emiPenalty;
  const currentEmiDue = balance && balance.partPaid > 0.001
    ? (payableToday.basis === 'due_with_penalty'
      ? amountPayableAsOfToday
      : Math.max(0, Math.round((emiFace - balance.partPaid) * 100) / 100))
    : emiFace;

  const allowedCollectionTypes = ['full_payment', 'part_payment', 'prepayment', 'settlement'];
  if (approvedPenaltyWaiver) {
    allowedCollectionTypes.push('penalty_waiver_close');
  }

  // under_review EMI with a screenshot usually means the customer uploaded proof
  const customerProof = pendingRep.status === 'under_review'
    ? {
        utr: pendingRep.utr_number || null,
        amount: num(pendingRep.amount),
        submittedAt: pendingRep.payment_date || null,
        screenshotUrl: pendingRep.screenshot_path || null,
      }
    : null;

  const pendingPunches = (pendingPunchRows || []).map((row) => ({
    id: row.id,
    collectedAmount: num(row.collected_amount || row.reference_amount),
    collectionType: row.collection_type || null,
    paymentMode: row.payment_mode || null,
    referenceNo: row.reference_no || null,
    proofUrl: row.proof_url || null,
    collectionDate: row.collection_date || null,
    remarks: row.remarks || null,
    requestedBy: row.requested_by != null ? Number(row.requested_by) : null,
    requestedByName: row.requested_by_name || null,
    requestedAt: row.requested_at || null,
  }));

  const waiverRemaining = approvedPenaltyWaiver
    ? Math.max(
        0,
        Math.round(
          (num(approvedPenaltyWaiver.agreed_settlement_amount) - num(approvedPenaltyWaiver.amount_received)) *
            100
        ) / 100
      )
    : null;

  return {
    loanApplicationId: loan.id,
    applicationNumber: publicLoanRef(loan),
    leadId: loan.lead_id || null,
    loanAccountNumber: loan.loan_account_number || null,
    borrowerName: loan.borrower_name,
    mobile: loan.mobile,
    userId: loan.user_id,
    repaymentId: pendingRep.id,
    referenceAmount: totalOutstanding,
    totalOutstanding,
    currentEmiDue: Math.round(currentEmiDue * 1000) / 1000,
    prepaidTotal,
    partPaymentBalance: balance || null,
    amountPayableAsOfToday,
    payableLateCharge: payableToday.lateCharge,
    minAmount: 1,
    maxAmount: totalOutstanding,
    principalOutstanding: settlement.principalOutstanding,
    penaltyOutstanding: settlement.penaltyOutstanding,
    collectionDate: asOfDateResolved,
    recordingDate: today,
    paymentDateEditable: !datesBlocked,
    minCollectionDate: disbursedDate || null,
    maxCollectionDate: today,
    softBackdateDays: policy.softBackdateDays,
    hardBackdateDays: policy.hardBackdateDays,
    backdateDays,
    requiresElevatedApproval: requiresElevatedApproval({
      amount: amountPayableAsOfToday,
      backdateDays,
      policy,
    }),
    dueDate: pendingRep.due_date,
    allowedCollectionTypes,
    customerProof,
    approvedSettlement: approvedSettlement
      ? {
          id: approvedSettlement.id,
          proposedAmount: num(approvedSettlement.proposed_settlement_amount),
          originalDue: num(approvedSettlement.original_due_amount),
        }
      : null,
    approvedPenaltyWaiver: approvedPenaltyWaiver
      ? {
          id: approvedPenaltyWaiver.id,
          agreedAmount: num(approvedPenaltyWaiver.agreed_settlement_amount),
          amountReceived: num(approvedPenaltyWaiver.amount_received),
          remainingAmount: waiverRemaining,
          waiverAmount: num(approvedPenaltyWaiver.waiver_amount),
          outstandingAmount: num(approvedPenaltyWaiver.outstanding_amount),
          contractDue: num(approvedPenaltyWaiver.contract_due),
          penaltyAmount: num(approvedPenaltyWaiver.penalty_amount),
        }
      : null,
    pendingPunches,
  };
}

async function submitPunch({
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
  adminId,
}) {
  const ref = String(referenceNo || '').trim();
  if (!ref || ref.length < 4) throw new Error('Reference number is required');

  const proof = String(proofUrl || '').trim();
  if (!proof) throw new Error('Payment screenshot is required');

  const type = normalizeCollectionType(collectionType);
  const amount = num(collectedAmount);
  if (amount <= 0) throw new Error('Collected amount must be greater than zero');

  if (!collectionDate) throw new Error('Collection / payment date is required');
  const date = String(collectionDate).slice(0, 10);

  const prefill = await getPrefill(loanApplicationId, date, { adminId });
  await assertUniqueReferenceNo(ref, loanApplicationId);
  if (Number(repaymentId) !== Number(prefill.repaymentId)) {
    throw new Error('Repayment mismatch — refresh and try again');
  }

  const outstanding = Math.round(num(prefill.totalOutstanding) * 100) / 100;
  const enteredWholeRupees = Math.abs(amount - Math.round(amount)) < 0.0001;
  // The collection UI displays INR rounded to whole rupees. Accept that exact
  // displayed value when it differs from the paise balance by normal rounding,
  // while continuing to reject amounts above the rounded balance.
  const displayedOutstanding = Math.round(outstanding);
  const isDisplayRoundingOnly =
    enteredWholeRupees &&
    amount === displayedOutstanding &&
    Math.abs(displayedOutstanding - outstanding) <= 0.5;
  if (amount > outstanding + 0.01 && !isDisplayRoundingOnly) {
    throw new Error(`Collected amount exceeds outstanding balance (₹${prefill.totalOutstanding.toFixed(2)})`);
  }

  let settlementId = null;
  let penaltyWaiverId = null;
  if (type === 'penalty_waiver_close') {
    if (!prefill.approvedPenaltyWaiver) {
      throw new Error('No approved penalty waiver for this loan. Request and approve a waiver first.');
    }
    penaltyWaiverId = Number(prefill.approvedPenaltyWaiver.id);
    const remaining = num(prefill.approvedPenaltyWaiver.remainingAmount);
    if (!(remaining > 0)) {
      throw new Error('Approved penalty waiver has already been fully paid');
    }
    // Allow partial receipts; closure happens only when cumulative cash covers the agreed amount.
    if (amount > remaining + 0.01) {
      throw new Error(
        `Collected amount cannot exceed the remaining agreed settlement (₹${remaining.toFixed(2)})`
      );
    }
  } else if (type === 'settlement') {
    if (prefill.approvedSettlement) {
      settlementId = Number(settlementRequestId || prefill.approvedSettlement.id);
      if (settlementId !== Number(prefill.approvedSettlement.id)) {
        throw new Error('Settlement request mismatch — refresh and try again');
      }
      if (amount + 0.01 < prefill.approvedSettlement.proposedAmount) {
        throw new Error(
          `Collected amount must be at least the agreed settlement amount (₹${prefill.approvedSettlement.proposedAmount.toFixed(2)})`
        );
      }
    }
  } else if (type === 'full_payment') {
    if (amount + 0.01 < prefill.currentEmiDue) {
      throw new Error(
        `Full payment requires at least the current EMI due (₹${prefill.currentEmiDue.toFixed(2)}). Use part payment for a lower amount.`
      );
    }
  } else if (type === 'prepayment') {
    const payableToday = num(prefill.amountPayableAsOfToday);
    if (payableToday <= 0) {
      throw new Error('No prepayment amount due — loan may already be cleared');
    }
    if (amount + 0.01 < payableToday) {
      throw new Error(
        `Prepayment / close requires at least Payable today (₹${payableToday.toFixed(2)})`
      );
    }
  } else if (type === 'part_payment') {
    if (amount + 0.01 >= prefill.currentEmiDue) {
      throw new Error(
        `Part payment must be less than the current EMI due (₹${prefill.currentEmiDue.toFixed(2)}). Use full payment instead.`
      );
    }
  }

  const now = getDbTimestamp();
  const backdateDays = Number(prefill.backdateDays || 0);
  const elevated = requiresElevatedApproval({
    amount,
    backdateDays,
    policy: {
      managerApproveMaxAmount: (await getCollectionPaymentPolicy()).managerApproveMaxAmount,
      managerApproveMaxBackdateDays: (await getCollectionPaymentPolicy()).managerApproveMaxBackdateDays,
    },
  });
  const punchRow = {
    loan_application_id: loanApplicationId,
    repayment_id: repaymentId,
    reference_amount: prefill.referenceAmount,
    collected_amount: amount,
    reference_no: ref,
    payment_mode: normalizePaymentMode(paymentMode),
    proof_url: proof,
    collection_date: date,
    collection_type: type,
    settlement_request_id: settlementId,
    remarks: remarks ? String(remarks).trim().slice(0, 512) : null,
    status: 'pending_approval',
    requested_by: adminId,
    requested_at: now,
    requires_elevated_approval: elevated ? 1 : 0,
    backdate_days: backdateDays,
  };
  if (penaltyWaiverId) {
    punchRow.penalty_waiver_id = penaltyWaiverId;
  }

  let insert;
  try {
    insert = await db.insert(TABLES.COLLECTION_PUNCHES, punchRow);
  } catch (insErr) {
    const msg = String(insErr.message || '');
    if (penaltyWaiverId && msg.includes('penalty_waiver_id')) {
      delete punchRow.penalty_waiver_id;
      try {
        insert = await db.insert(TABLES.COLLECTION_PUNCHES, punchRow);
      } catch (retryErr) {
        if (String(retryErr.message || '').includes('requires_elevated_approval')
          || String(retryErr.message || '').includes('backdate_days')) {
          delete punchRow.requires_elevated_approval;
          delete punchRow.backdate_days;
          insert = await db.insert(TABLES.COLLECTION_PUNCHES, punchRow);
        } else {
          throw retryErr;
        }
      }
    } else if (msg.includes('requires_elevated_approval') || msg.includes('backdate_days')) {
      delete punchRow.requires_elevated_approval;
      delete punchRow.backdate_days;
      insert = await db.insert(TABLES.COLLECTION_PUNCHES, punchRow);
    } else {
      throw insErr;
    }
  }

  await eventService.recordEvent({
    eventType: 'COLLECTION_PUNCH_SUBMITTED',
    targetTable: TABLES.COLLECTION_PUNCHES,
    targetId: insert.insertId,
    adminId,
    payload: {
      loanApplicationId,
      repaymentId,
      collectionType: type,
      collectionDate: date,
      recordingAt: now,
      amount,
      referenceNo: ref,
      backdateDays,
      requiresElevatedApproval: elevated,
    },
  });

  if (type !== 'settlement') {
    await db.update(
      TABLES.REPAYMENTS,
      { status: 'under_review', updated_at: now },
      'id = ? AND status = ?',
      [repaymentId, 'pending']
    );
  }

  await clearReportingCaches();

  return {
    punchId: insert.insertId,
    status: 'pending_approval',
    collectedAmount: amount,
    referenceAmount: prefill.referenceAmount,
    collectionDate: date,
    collectionType: type,
  };
}

async function listPending({ page = 1, limit = 20, search = '' } = {}) {
  const p = Math.max(1, parseInt(page, 10));
  const l = Math.min(100, Math.max(1, parseInt(limit, 10)));
  const offset = (p - 1) * l;
  const params = ['pending_approval'];
  let searchSql = '';
  if (search && String(search).trim()) {
    const q = `%${String(search).trim()}%`;
    searchSql = ` AND (la.lead_id LIKE ? OR la.loan_account_number LIKE ? OR up.full_name LIKE ? OR cp.reference_no LIKE ?)`;
    params.push(q, q, q, q);
  }

  const countRow = await db.query(
    `SELECT COUNT(*) AS total
     FROM ${TABLES.COLLECTION_PUNCHES} cp
     JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = cp.loan_application_id
     LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = la.user_id
     WHERE cp.status = ? ${searchSql}`,
    params
  );

  const rows = await db.queryAll(
    `SELECT cp.*, la.lead_id, la.loan_account_number, up.full_name AS borrower_name,
            req.full_name AS requested_by_name
     FROM ${TABLES.COLLECTION_PUNCHES} cp
     JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = cp.loan_application_id
     LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = la.user_id
     LEFT JOIN ${TABLES.ADMINS} req ON req.id = cp.requested_by
     WHERE cp.status = ? ${searchSql}
     ORDER BY cp.requested_at DESC
     LIMIT ? OFFSET ?`,
    [...params, l, offset]
  );

  return {
    punches: rows || [],
    pagination: {
      page: p,
      limit: l,
      total: Number(countRow?.total || 0),
      totalPages: Math.ceil(Number(countRow?.total || 0) / l) || 1,
    },
  };
}

async function approveFullPayment(punch, punchId, adminId, connection) {
  const amountPaid = num(punch.collected_amount || punch.reference_amount);
  const contractualPrincipal = num(punch.amount);
  const storedPenalty = num(punch.penalty_component);
  const paymentDate = toDateString(punch.collection_date) || getDbDate();
  const daysOverdue = daysBetweenDateStrings(punch.due_date, punch.collection_date);
  const paymentDatePenalty = daysOverdue > 0
    ? collectionService.calculatePenalty(contractualPrincipal, daysOverdue)
    : 0;
  const historicalPayment = paymentDate && paymentDate < getDbDate();
  const partPayments = await db.queryAll(
    `SELECT amount, payment_date, allocated_amount
     FROM tbl_part_payments
     WHERE loan_application_id = ? AND status IN ('recorded', 'allocated')`,
    [punch.loan_application_id]
  ).catch(() => []);
  const balance = computeBalanceAfterPartPayments({
    repayments: [{
      id: punch.repayment_id,
      amount: contractualPrincipal,
      penalty_component: historicalPayment ? 0 : storedPenalty,
      due_date: punch.due_date,
      status: 'pending',
    }],
    partPayments,
    asOfDate: paymentDate,
  });
  const emiBalance = balance.emis.find((row) => Number(row.id) === Number(punch.repayment_id));
  const principal = num(emiBalance?.unpaidBeforeFine ?? contractualPrincipal);
  const penaltyDue = balance.partPaid > 0.001
    ? num(emiBalance?.lateCharge)
    : daysOverdue == null
      ? storedPenalty
      : historicalPayment
        ? paymentDatePenalty
        : Math.max(storedPenalty, paymentDatePenalty);
  const emiDue = principal + penaltyDue;

  if (amountPaid + 0.01 < emiDue) {
    throw new Error(
      `Collected amount (₹${amountPaid.toFixed(2)}) is less than EMI due (₹${emiDue.toFixed(2)}). Reject and re-submit as part payment.`
    );
  }

  // Cash above the EMI is the late charge. Only the cron-accrued part sits in Interest_Receivable;
  // the live (not yet accrued) part is recognised as income now.
  const lateCharge = Math.max(0, Math.round((amountPaid - principal) * 100) / 100);
  const accruedPenaltyPaid = Math.min(penaltyDue, lateCharge);
  const unaccruedPenaltyPaid = Math.round((lateCharge - accruedPenaltyPaid) * 100) / 100;

  const { paidAt } = resolvePaymentTimestamps(paymentDate);
  await connection.execute(
    `UPDATE ${TABLES.REPAYMENTS}
     SET status = 'paid',
         paid_at = ?,
         payment_date = ?,
         payment_mode = ?,
         penalty_component = ?
     WHERE id = ?`,
    [
      paidAt,
      paymentDate,
      toRepaymentPaymentMode(punch.payment_mode),
      lateCharge,
      punch.repayment_id,
    ]
  );

  await ledgerService.postBalancedEntry({
    transactionId: `COLL-PUNCH-${punchId}-${Date.now()}`,
    loanId: punch.loan_application_id,
    userId: punch.user_id,
    entryType: 'REPAYMENT',
    adminId,
    postings: [
      {
        accountName: 'Cash_At_Bank',
        accountType: 'asset',
        debit: amountPaid,
        description: `Collection punch ${punch.reference_no}`,
      },
      {
        accountName: 'Loan_Receivable',
        accountType: 'asset',
        credit: principal,
        description: 'Principal repayment',
      },
      ...(accruedPenaltyPaid > 0
        ? [{
            accountName: 'Interest_Receivable',
            accountType: 'asset',
            credit: accruedPenaltyPaid,
            description: 'Penalty payment',
          }]
        : []),
      ...(unaccruedPenaltyPaid > 0
        ? [{
            accountName: 'Interest_Income',
            accountType: 'revenue',
            credit: unaccruedPenaltyPaid,
            description: 'Late charge collected',
          }]
        : []),
    ],
  });

  try {
    const enachCollectionAlertService = require('../../kyc/services/enachCollectionAlertService');
    await enachCollectionAlertService.checkPayAfterPresentment(punch.repayment_id, {
      adminId,
      source: 'collection_punch',
      amount: amountPaid,
    });
  } catch (alertErr) {
    console.warn('[CollectionPunch] eNACH duplicate alert check failed:', alertErr.message);
  }

  try {
    const mandateService = require('../../kyc/services/mandateService');
    await mandateService.cancelPresentment(punch.repayment_id, {
      adminId,
      reason: 'Collection punch full payment — cancel pending eNACH presentment',
      source: 'collection_punch',
      autoLocalVoidOnUnsupported: true,
      confirmPastPresentmentDate: true,
    }).catch((e) => {
      if (e.code !== 'NO_PRESENTMENT' && e.code !== 'NOT_FOUND') {
        console.warn('[CollectionPunch] eNACH cancel skipped:', e.message);
      }
    });
  } catch (cancelErr) {
    console.warn('[CollectionPunch] eNACH presentment cancel failed:', cancelErr.message);
  }
}

async function approvePartPayment(punch, punchId, adminId) {
  const amountPaid = num(punch.collected_amount || punch.reference_amount);
  const paymentDate = punch.collection_date || getDbTimestamp().slice(0, 10);
  const now = getDbTimestamp();

  await db.update(
    TABLES.REPAYMENTS,
    { status: 'pending', updated_at: now },
    KEEP_CUSTOMER_PROOF_WHERE,
    [punch.repayment_id, 'under_review']
  );

  const connection = await db.beginTransaction();
  try {
    const insertResult = await connection.execute(
      `INSERT INTO tbl_part_payments
       (loan_application_id, user_id, amount, payment_date, payment_mode, reference_no,
        recorded_by_admin, remarks, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'recorded', NOW(), NOW())`,
      [
        punch.loan_application_id,
        punch.user_id,
        amountPaid,
        paymentDate,
        punch.payment_mode || 'OTHER',
        punch.reference_no,
        adminId,
        punch.remarks || `Collection punch #${punchId}`,
      ]
    );
    const partPaymentId = insertResult[0].insertId;

    const { allocated } = await partPaymentService.allocatePartPaymentToRepayments(
      punch.loan_application_id,
      amountPaid,
      connection
    );

    await connection.execute(
      `UPDATE tbl_part_payments
       SET allocated_amount = ?, status = ?, updated_at = NOW()
       WHERE id = ?`,
      [allocated, allocated > 0 ? 'allocated' : 'recorded', partPaymentId]
    );

    await connection.execute(
      `UPDATE ${TABLES.COLLECTION_PUNCHES}
       SET status = 'approved', approved_by = ?, approved_at = ?
       WHERE id = ?`,
      [adminId, now, punchId]
    );

    await db.commit(connection);

    await ledgerService.postBalancedEntry({
      transactionId: `COLL-PART-${punchId}-${Date.now()}`,
      loanId: punch.loan_application_id,
      userId: punch.user_id,
      entryType: 'PART_PAYMENT',
      adminId,
      postings: [
        {
          accountName: 'Cash_At_Bank',
          accountType: 'asset',
          debit: amountPaid,
          description: `Part payment via collection punch ${punch.reference_no}`,
        },
        {
          accountName: 'Loan_Receivable',
          accountType: 'asset',
          credit: amountPaid,
          description: `Part payment via collection punch #${punchId}`,
        },
      ],
    }).catch((err) => console.error('[CollectionPunch] Part payment ledger failed:', err.message));

    return { partPaymentId, allocated };
  } catch (err) {
    await db.rollback(connection);
    throw err;
  }
}

async function approvePrepayment(punch, punchId, adminId) {
  const amountPaid = num(punch.collected_amount || punch.reference_amount);
  if (amountPaid <= 0) {
    throw new Error('Prepayment amount must be greater than zero');
  }

  const now = getDbTimestamp();
  const { paymentDate, paidAt } = resolvePaymentTimestamps(punch.collection_date);
  let principalComponent = amountPaid;
  let interestComponent = 0;
  const connection = await db.beginTransaction();
  try {
    const [loanRows] = await connection.execute(
      `SELECT approved_amount, principal_amount
       FROM ${TABLES.LOAN_APPLICATIONS}
       WHERE id = ?`,
      [punch.loan_application_id]
    );
    const [paidRows] = await connection.execute(
      `SELECT COALESCE(SUM(amount), 0) AS total
       FROM ${TABLES.REPAYMENTS}
       WHERE loan_application_id = ? AND status = 'paid'`,
      [punch.loan_application_id]
    );
    const loan = loanRows?.[0] || {};
    const principalLimit = num(loan.approved_amount) || num(loan.principal_amount);
    if (principalLimit > 0) {
      const remainingPrincipal = Math.max(0, principalLimit - num(paidRows?.[0]?.total));
      if (amountPaid > remainingPrincipal) {
        principalComponent = Math.round(remainingPrincipal * 100) / 100;
        interestComponent = Math.round((amountPaid - remainingPrincipal) * 100) / 100;
      }
    }

    // Mark the schedule row paid and store cash split on components only.
    // Keep the original scheduled `amount` and do not rewrite loan
    // total_repayment_amount / interest_amount — those are contract due figures
    // for Account 360 Expected repayment.
    // Persist business payment_date / historical paid_at from collection_date so
    // interest and MIS use the customer's actual payment day, not entry day.
    await connection.execute(
      `UPDATE ${TABLES.REPAYMENTS}
       SET status = 'paid',
           principal_component = ?,
           interest_component = ?,
           penalty_component = 0,
           paid_at = COALESCE(paid_at, ?),
           payment_date = COALESCE(payment_date, ?),
           payment_mode = COALESCE(payment_mode, ?)
       WHERE id = ? AND status != 'paid'`,
      [
        principalComponent,
        interestComponent,
        paidAt,
        paymentDate,
        toRepaymentPaymentMode(punch.payment_mode),
        punch.repayment_id,
      ]
    );

    await connection.execute(
      `UPDATE ${TABLES.REPAYMENTS}
       SET status = 'paid',
           amount = 0,
           principal_component = 0,
           interest_component = 0,
           penalty_component = 0,
           paid_at = COALESCE(paid_at, ?),
           payment_date = COALESCE(payment_date, ?)
       WHERE loan_application_id = ? AND id != ? AND status != 'paid'`,
      [paidAt, paymentDate, punch.loan_application_id, punch.repayment_id]
    );

    await connection.execute(
      `UPDATE ${TABLES.COLLECTION_PUNCHES}
       SET status = 'approved', approved_by = ?, approved_at = ?
       WHERE id = ?`,
      [adminId, now, punchId]
    );

    await db.commit(connection);
  } catch (err) {
    await db.rollback(connection);
    throw err;
  }

  await ledgerService.postBalancedEntry({
    transactionId: `COLL-PREPAY-${punchId}-${Date.now()}`,
    loanId: punch.loan_application_id,
    userId: punch.user_id,
    entryType: 'PREPAYMENT',
    adminId,
    postings: [
      {
        accountName: 'Cash_At_Bank',
        accountType: 'asset',
        debit: amountPaid,
        description: `Prepayment / close via collection punch ${punch.reference_no}`,
      },
      ...(principalComponent > 0
        ? [{
            accountName: 'Loan_Receivable',
            accountType: 'asset',
            credit: principalComponent,
            description: `Prepayment / close via collection punch #${punchId}`,
          }]
        : []),
      ...(interestComponent > 0
        ? [{
            accountName: 'Interest_Income',
            accountType: 'revenue',
            credit: interestComponent,
            description: `Interest portion of prepayment via collection punch #${punchId}`,
          }]
        : []),
    ],
  }).catch((err) => console.error('[CollectionPunch] Prepayment ledger failed:', err.message));

  return { amountPaid };
}

async function createSettlementRequestFromPunch(punch, adminId) {
  const insert = await db.insert('tbl_settlement_requests', {
    loan_application_id: punch.loan_application_id,
    user_id: punch.user_id,
    requested_by_admin: punch.requested_by || adminId,
    original_due_amount: num(punch.reference_amount),
    proposed_settlement_amount: num(punch.collected_amount || punch.reference_amount),
    reason_for_settlement: 'Recorded from collection punch',
    status: 'approved',
    approved_by_admin: adminId,
    approval_remarks: punch.reference_no
      ? `Created from collection punch ${punch.reference_no}`
      : 'Created from collection punch',
    action_taken_at: getDbTimestamp(),
  });
  await db.update(
    TABLES.COLLECTION_PUNCHES,
    { settlement_request_id: insert.insertId },
    'id = ?',
    [punch.id]
  );
  return insert.insertId;
}

async function updatePunch(punchId, adminId, updates = {}) {
  const punch = await db.query(
    `SELECT * FROM ${TABLES.COLLECTION_PUNCHES} WHERE id = ? AND status = 'pending_approval'`,
    [punchId]
  );
  if (!punch) throw new Error('Pending collection punch not found');
  if (Number(punch.requested_by) !== Number(adminId)) {
    throw new Error('Only the maker who submitted this collection can update it');
  }

  const nextType = updates.collectionType != null
    ? normalizeCollectionType(updates.collectionType)
    : normalizeCollectionType(punch.collection_type || 'full_payment');
  const nextAmount = updates.collectedAmount != null
    ? num(updates.collectedAmount)
    : num(punch.collected_amount);
  const nextDate = updates.collectionDate != null
    ? String(updates.collectionDate).slice(0, 10)
    : String(punch.collection_date || '').slice(0, 10);
  const nextRef = updates.referenceNo != null
    ? String(updates.referenceNo).trim()
    : String(punch.reference_no || '').trim();
  const nextProof = updates.proofUrl != null
    ? String(updates.proofUrl).trim()
    : String(punch.proof_url || '').trim();
  const nextMode = updates.paymentMode != null
    ? normalizePaymentMode(updates.paymentMode)
    : normalizePaymentMode(punch.payment_mode);
  const nextRemarks = updates.remarks !== undefined
    ? (updates.remarks ? String(updates.remarks).trim().slice(0, 512) : null)
    : punch.remarks;

  if (!nextRef || nextRef.length < 4) throw new Error('Reference number is required');
  if (!nextProof) throw new Error('Payment screenshot is required');
  if (!(nextAmount > 0)) throw new Error('Collected amount must be greater than zero');
  if (!isValidDateString(nextDate)) throw new Error('Invalid collection date');

  const prefill = await getPrefill(punch.loan_application_id, nextDate, { adminId });
  await assertUniqueReferenceNo(nextRef, punch.loan_application_id, { excludePunchId: punchId });
  if (Number(punch.repayment_id) !== Number(prefill.repaymentId)) {
    throw new Error('Repayment mismatch — refresh and try again');
  }

  const outstanding = Math.round(num(prefill.totalOutstanding) * 100) / 100;
  const enteredWholeRupees = Math.abs(nextAmount - Math.round(nextAmount)) < 0.0001;
  const displayedOutstanding = Math.round(outstanding);
  const isDisplayRoundingOnly =
    enteredWholeRupees &&
    nextAmount === displayedOutstanding &&
    Math.abs(displayedOutstanding - outstanding) <= 0.5;
  if (nextAmount > outstanding + 0.01 && !isDisplayRoundingOnly) {
    throw new Error(`Collected amount exceeds outstanding balance (₹${prefill.totalOutstanding.toFixed(2)})`);
  }

  let settlementId = punch.settlement_request_id || null;
  let penaltyWaiverId = punch.penalty_waiver_id || null;

  if (nextType === 'penalty_waiver_close') {
    if (!prefill.approvedPenaltyWaiver) {
      throw new Error('No approved penalty waiver for this loan. Request and approve a waiver first.');
    }
    penaltyWaiverId = Number(prefill.approvedPenaltyWaiver.id);
    const remaining = num(prefill.approvedPenaltyWaiver.remainingAmount);
    if (!(remaining > 0)) {
      throw new Error('Approved penalty waiver has already been fully paid');
    }
    if (nextAmount > remaining + 0.01) {
      throw new Error(
        `Collected amount cannot exceed the remaining agreed settlement (₹${remaining.toFixed(2)})`
      );
    }
  } else if (nextType === 'settlement') {
    if (prefill.approvedSettlement) {
      settlementId = Number(prefill.approvedSettlement.id);
      if (nextAmount + 0.01 < prefill.approvedSettlement.proposedAmount) {
        throw new Error(
          `Collected amount must be at least the agreed settlement amount (₹${prefill.approvedSettlement.proposedAmount.toFixed(2)})`
        );
      }
    }
  } else if (nextType === 'full_payment') {
    if (nextAmount + 0.01 < prefill.currentEmiDue) {
      throw new Error(
        `Full payment requires at least the current EMI due (₹${prefill.currentEmiDue.toFixed(2)}). Use part payment for a lower amount.`
      );
    }
  } else if (nextType === 'prepayment') {
    const payableToday = num(prefill.amountPayableAsOfToday);
    if (payableToday <= 0) {
      throw new Error('No prepayment amount due — loan may already be cleared');
    }
    if (nextAmount + 0.01 < payableToday) {
      throw new Error(
        `Prepayment / close requires at least Payable today (₹${payableToday.toFixed(2)})`
      );
    }
  } else if (nextType === 'part_payment') {
    if (nextAmount + 0.01 >= prefill.currentEmiDue) {
      throw new Error(
        `Part payment must be less than the current EMI due (₹${prefill.currentEmiDue.toFixed(2)}). Use full payment instead.`
      );
    }
  }

  const policy = await getCollectionPaymentPolicy();
  const backdateDays = Number(prefill.backdateDays || 0);
  const elevated = requiresElevatedApproval({
    amount: nextAmount,
    backdateDays,
    policy,
  });
  const patch = {
    collected_amount: nextAmount,
    reference_amount: prefill.referenceAmount,
    reference_no: nextRef,
    payment_mode: nextMode,
    proof_url: nextProof,
    collection_date: nextDate,
    collection_type: nextType,
    settlement_request_id: settlementId,
    remarks: nextRemarks,
    requires_elevated_approval: elevated ? 1 : 0,
    backdate_days: backdateDays,
  };
  if (penaltyWaiverId) {
    patch.penalty_waiver_id = penaltyWaiverId;
  }

  try {
    await db.update(TABLES.COLLECTION_PUNCHES, patch, 'id = ? AND status = ?', [
      punchId,
      'pending_approval',
    ]);
  } catch (updErr) {
    const msg = String(updErr.message || '');
    if (penaltyWaiverId && msg.includes('penalty_waiver_id')) {
      delete patch.penalty_waiver_id;
      try {
        await db.update(TABLES.COLLECTION_PUNCHES, patch, 'id = ? AND status = ?', [
          punchId,
          'pending_approval',
        ]);
      } catch (retryErr) {
        if (String(retryErr.message || '').includes('requires_elevated_approval')
          || String(retryErr.message || '').includes('backdate_days')) {
          delete patch.requires_elevated_approval;
          delete patch.backdate_days;
          await db.update(TABLES.COLLECTION_PUNCHES, patch, 'id = ? AND status = ?', [
            punchId,
            'pending_approval',
          ]);
        } else {
          throw retryErr;
        }
      }
    } else if (msg.includes('requires_elevated_approval') || msg.includes('backdate_days')) {
      delete patch.requires_elevated_approval;
      delete patch.backdate_days;
      await db.update(TABLES.COLLECTION_PUNCHES, patch, 'id = ? AND status = ?', [
        punchId,
        'pending_approval',
      ]);
    } else {
      throw updErr;
    }
  }

  await eventService.recordEvent({
    eventType: 'COLLECTION_PUNCH_UPDATED',
    targetTable: TABLES.COLLECTION_PUNCHES,
    targetId: punchId,
    adminId,
    payload: {
      before: {
        amount: num(punch.collected_amount),
        collectionDate: punch.collection_date,
        collectionType: punch.collection_type,
        referenceNo: punch.reference_no,
      },
      after: {
        amount: nextAmount,
        collectionDate: nextDate,
        collectionType: nextType,
        referenceNo: nextRef,
        backdateDays,
        requiresElevatedApproval: elevated,
      },
    },
  });

  return {
    punchId,
    status: 'pending_approval',
    collectedAmount: nextAmount,
    collectionType: nextType,
  };
}

async function assertPunchApproverAllowed(punch, { isElevatedChecker = false } = {}) {
  const policy = await getCollectionPaymentPolicy();
  const backdateDays = punch.backdate_days != null
    ? Number(punch.backdate_days)
    : computeBackdateDays(punch.collection_date, getDbDate());
  const elevated = punch.requires_elevated_approval != null
    ? Boolean(Number(punch.requires_elevated_approval))
    : requiresElevatedApproval({
      amount: num(punch.collected_amount || punch.reference_amount),
      backdateDays,
      policy,
    });
  if (elevated && !isElevatedChecker) {
    throw new Error(
      'This backdated or high-value collection requires elevated approval (operations manager / admin)'
    );
  }
  return { elevated, backdateDays };
}

async function approvePunch(punchId, adminId, options = {}) {
  const punch = await db.query(
    `SELECT cp.*, r.user_id, r.amount, r.penalty_component, r.loan_application_id, r.due_date
     FROM ${TABLES.COLLECTION_PUNCHES} cp
     JOIN ${TABLES.REPAYMENTS} r ON r.id = cp.repayment_id
     WHERE cp.id = ? AND cp.status = 'pending_approval'`,
    [punchId]
  );
  if (!punch) throw new Error('Pending collection punch not found');

  await assertPunchApproverAllowed(punch, {
    isElevatedChecker: Boolean(options.isElevatedChecker),
  });

  const earlierPending = await db.query(
    `SELECT id, reference_no, collected_amount, requested_at
     FROM ${TABLES.COLLECTION_PUNCHES}
     WHERE loan_application_id = ?
       AND status = 'pending_approval'
       AND (
         requested_at < ?
         OR (requested_at = ? AND id < ?)
       )
     ORDER BY requested_at ASC, id ASC
     LIMIT 1`,
    [punch.loan_application_id, punch.requested_at, punch.requested_at, punch.id]
  );
  if (earlierPending) {
    throw new Error(
      `Approve earlier collection first (punch #${earlierPending.id}` +
        `${earlierPending.reference_no ? ` · ${earlierPending.reference_no}` : ''}` +
        ` · ₹${num(earlierPending.collected_amount).toFixed(2)})`
    );
  }

  const collectionType = normalizeCollectionType(punch.collection_type || 'full_payment');
  const now = getDbTimestamp();

  if (collectionType === 'penalty_waiver_close') {
    let waiverId = punch.penalty_waiver_id;
    if (!waiverId) {
      const approved = await penaltyWaiverService.getApprovedWaiver(punch.loan_application_id);
      waiverId = approved?.id;
    }
    if (!waiverId) {
      throw new Error('No approved penalty waiver linked to this collection punch');
    }

    // Return the EMI to pending before cash/waiver posting so part-payment allocation
    // and full close can see open schedule rows (customer proof rows stay under_review).
    await db.update(
      TABLES.REPAYMENTS,
      { status: 'pending', updated_at: now },
      KEEP_CUSTOMER_PROOF_WHERE,
      [punch.repayment_id, 'under_review']
    );

    const closeResult = await penaltyWaiverService.applyPenaltyWaiverPayment(waiverId, {
      amountPaid: num(punch.collected_amount || punch.reference_amount),
      paymentMode: punch.payment_mode || 'BANK_TRANSFER',
      adminId,
      referenceNo: punch.reference_no,
      collectionDate: punch.collection_date,
    });

    await db.update(
      TABLES.COLLECTION_PUNCHES,
      {
        status: 'approved',
        approved_by: adminId,
        approved_at: now,
        penalty_waiver_id: waiverId,
      },
      'id = ?',
      [punchId]
    ).catch(async (updErr) => {
      if (String(updErr.message || '').includes('penalty_waiver_id')) {
        await db.update(
          TABLES.COLLECTION_PUNCHES,
          { status: 'approved', approved_by: adminId, approved_at: now },
          'id = ?',
          [punchId]
        );
      } else {
        throw updErr;
      }
    });

    await eventService.recordEvent({
      eventType: 'COLLECTION_PUNCH_APPROVED',
      targetTable: TABLES.COLLECTION_PUNCHES,
      targetId: punchId,
      adminId,
      payload: {
        loanApplicationId: punch.loan_application_id,
        collectionType: 'penalty_waiver_close',
        penaltyWaiverId: waiverId,
        referenceNo: punch.reference_no,
        amount: num(punch.collected_amount),
        collectionDate: punch.collection_date,
        recordingAt: punch.requested_at,
        closed: Boolean(closeResult.closed),
      },
    });

    await clearReportingCaches();

    return {
      punchId,
      status: 'approved',
      collectionType: 'penalty_waiver_close',
      closeResult,
    };
  }

  if (collectionType === 'settlement') {
    const settlementRequestId = punch.settlement_request_id || await createSettlementRequestFromPunch(punch, adminId);

    await collectionService.recordSettlementPayment(settlementRequestId, {
      amountPaid: num(punch.collected_amount || punch.reference_amount),
      paymentMode: punch.payment_mode || 'BANK_TRANSFER',
      adminId,
    });

    await db.update(
      TABLES.REPAYMENTS,
      { status: 'pending', updated_at: now },
      KEEP_CUSTOMER_PROOF_WHERE,
      [punch.repayment_id, 'under_review']
    );

    await db.update(
      TABLES.COLLECTION_PUNCHES,
      { status: 'approved', approved_by: adminId, approved_at: now },
      'id = ?',
      [punchId]
    );

    await eventService.recordEvent({
      eventType: 'COLLECTION_PUNCH_APPROVED',
      targetTable: TABLES.COLLECTION_PUNCHES,
      targetId: punchId,
      adminId,
      payload: {
        loanApplicationId: punch.loan_application_id,
        collectionType: 'settlement',
        settlementRequestId,
        referenceNo: punch.reference_no,
        amount: num(punch.collected_amount),
        collectionDate: punch.collection_date,
        recordingAt: punch.requested_at,
      },
    });

    await clearReportingCaches();

    return {
      punchId,
      status: 'approved',
      collectionType: 'settlement',
      closeResult: { closed: true },
    };
  }

  if (collectionType === 'part_payment') {
    const partResult = await approvePartPayment(punch, punchId, adminId);

    await collectionService.resolvePendingPtpsForLoan(punch.loan_application_id, {
      reason: 'Auto-resolved via part payment collection punch',
    }).catch((err) => console.error('[CollectionPunch] PTP resolve failed:', err.message));

    await eventService.recordEvent({
      eventType: 'COLLECTION_PUNCH_APPROVED',
      targetTable: TABLES.COLLECTION_PUNCHES,
      targetId: punchId,
      adminId,
      payload: {
        loanApplicationId: punch.loan_application_id,
        collectionType: 'part_payment',
        referenceNo: punch.reference_no,
        amount: num(punch.collected_amount),
        partPaymentId: partResult.partPaymentId,
        collectionDate: punch.collection_date,
        recordingAt: punch.requested_at,
      },
    });

    const closeResult = await loanClosureService.tryCloseLoanIfFullyPaid(punch.loan_application_id, {
      remarkLine: 'Auto-closed after part payment collection punch',
    });

    await clearReportingCaches();

    return {
      punchId,
      status: 'approved',
      collectionType: 'part_payment',
      closeResult,
      ...partResult,
    };
  }

  if (collectionType === 'prepayment') {
    const prepayResult = await approvePrepayment(punch, punchId, adminId);

    await collectionService.resolvePendingPtpsForLoan(punch.loan_application_id, {
      reason: 'Auto-resolved via prepayment / close collection punch',
    }).catch((err) => console.error('[CollectionPunch] PTP resolve failed:', err.message));

    await eventService.recordEvent({
      eventType: 'COLLECTION_PUNCH_APPROVED',
      targetTable: TABLES.COLLECTION_PUNCHES,
      targetId: punchId,
      adminId,
      payload: {
        loanApplicationId: punch.loan_application_id,
        collectionType: 'prepayment',
        referenceNo: punch.reference_no,
        amount: num(punch.collected_amount),
        collectionDate: punch.collection_date,
        recordingAt: punch.requested_at,
        paymentDate: toDateString(punch.collection_date),
      },
    });

    const closeResult = await loanClosureService.tryCloseLoanIfFullyPaid(punch.loan_application_id, {
      remarkLine: 'Auto-closed after prepayment collection punch',
    });

    await clearReportingCaches();

    return {
      punchId,
      status: 'approved',
      collectionType: 'prepayment',
      closeResult,
      ...prepayResult,
    };
  }

  const connection = await db.beginTransaction();
  try {
    await approveFullPayment(punch, punchId, adminId, connection);

    await connection.execute(
      `UPDATE ${TABLES.COLLECTION_PUNCHES}
       SET status = 'approved', approved_by = ?, approved_at = ?
       WHERE id = ?`,
      [adminId, now, punchId]
    );

    await db.commit(connection);
  } catch (err) {
    await db.rollback(connection);
    throw err;
  }

  await collectionService.resolvePendingPtpsForLoan(punch.loan_application_id, {
    reason: 'Auto-resolved via full payment collection punch',
  }).catch((err) => console.error('[CollectionPunch] PTP resolve failed:', err.message));

  await eventService.recordEvent({
    eventType: 'COLLECTION_PUNCH_APPROVED',
    targetTable: TABLES.COLLECTION_PUNCHES,
    targetId: punchId,
    adminId,
    payload: {
      loanApplicationId: punch.loan_application_id,
      repaymentId: punch.repayment_id,
      referenceNo: punch.reference_no,
      amount: num(punch.collected_amount || punch.reference_amount),
      collectionType: 'full_payment',
      collectionDate: punch.collection_date,
      recordingAt: punch.requested_at,
      paymentDate: toDateString(punch.collection_date),
    },
  });

  const closeResult = await loanClosureService.tryCloseLoanIfFullyPaid(punch.loan_application_id, {
    remarkLine: 'Auto-closed after collection punch approval',
  });

  await clearReportingCaches();

  return {
    punchId,
    status: 'approved',
    collectionType: 'full_payment',
    closeResult,
  };
}

async function rejectPunch(punchId, adminId, reason) {
  if (!reason || !String(reason).trim()) throw new Error('Rejection reason is required');

  const punch = await db.select(TABLES.COLLECTION_PUNCHES, '*', 'id = ? AND status = ?', [
    punchId,
    'pending_approval',
  ]);
  if (!punch) throw new Error('Pending collection punch not found');

  const now = getDbTimestamp();
  await db.update(
    TABLES.COLLECTION_PUNCHES,
    {
      status: 'rejected',
      approved_by: adminId,
      approved_at: now,
      rejection_reason: String(reason).trim(),
    },
    'id = ?',
    [punchId]
  );

  if (punch.collection_type !== 'settlement') {
    await db.update(
      TABLES.REPAYMENTS,
      { status: 'pending', updated_at: now },
      KEEP_CUSTOMER_PROOF_WHERE,
      [punch.repayment_id, 'under_review']
    );
  }

  await eventService.recordEvent({
    eventType: 'COLLECTION_PUNCH_REJECTED',
    targetTable: TABLES.COLLECTION_PUNCHES,
    targetId: punchId,
    adminId,
    payload: {
      loanApplicationId: punch.loan_application_id,
      collectionType: punch.collection_type,
      collectionDate: punch.collection_date,
      recordingAt: punch.requested_at,
      amount: num(punch.collected_amount),
      reason: String(reason).trim(),
    },
  });

  await clearReportingCaches();

  return { punchId, status: 'rejected' };
}

/**
 * Reverse an approved punch so Payments Ledger / Loan Book stop counting its cash.
 * Marks the punch reversed and soft-voids matching COLL-PUNCH / COLL-PART ledger TXs.
 */
async function reverseApprovedPunch(punchId, adminId, reason) {
  if (!reason || !String(reason).trim()) throw new Error('Reversal reason is required');

  const punch = await db.select(TABLES.COLLECTION_PUNCHES, '*', 'id = ? AND status = ?', [
    punchId,
    'approved',
  ]);
  if (!punch) throw new Error('Approved collection punch not found');

  const now = getDbTimestamp();
  const reasonText = String(reason).trim();
  const txRows = await db.queryAll(
    `SELECT DISTINCT transaction_id
     FROM tbl_ledger_entries
     WHERE loan_application_id = ?
       AND (
         transaction_id LIKE ?
         OR transaction_id LIKE ?
       )`,
    [punch.loan_application_id, `COLL-PUNCH-${punchId}-%`, `COLL-PART-${punchId}-%`]
  );

  const voided = [];
  for (const row of txRows || []) {
    const result = await ledgerService.voidTransaction(row.transaction_id, {
      reason: reasonText,
      adminId,
    });
    voided.push(result);
  }

  await db.update(
    TABLES.COLLECTION_PUNCHES,
    {
      status: 'reversed',
      rejection_reason: reasonText,
      approved_by: adminId || punch.approved_by,
      approved_at: punch.approved_at || now,
      updated_at: now,
    },
    'id = ?',
    [punchId]
  );

  await clearReportingCaches();

  return {
    punchId,
    status: 'reversed',
    voidedTransactions: voided,
  };
}

module.exports = {
  getPrefill,
  submitPunch,
  updatePunch,
  listPending,
  approvePunch,
  rejectPunch,
  reverseApprovedPunch,
  assertValidCollectionDate,
  assertUniqueReferenceNo,
  resolvePaymentTimestamps,
  assertPunchApproverAllowed,
  normalizeCollectionType,
  normalizePaymentMode,
};
