/**
 * Composes the Account 360 view for a loan account (LAN / application ref).
 */
const db = require('../../../../config/database');
const TABLES = require('../../../../config/tables');
const { resolveApplicationRef } = require('../../../../utils/loan/resolveApplicationRef');
const { publicLoanRef } = require('../../../../utils/identity/customerIdentity');
const { resolveDisplayUrl } = require('../../../../utils/loan/mediaDisplay');
const loanAccountViewService = require('./loanAccountViewService');
const collectionService = require('../../../collection/services/collectionService');
const partPaymentService = require('../../../loan/services/repayment/partPaymentService');
const penaltyWaiverService = require('../../../collection/services/penaltyWaiverService');
const { computeBalanceAfterPartPayments } = require('./earlySettlementUtils');
const { APPLICATION_STATUS } = require('../../../../config/constants');

function resolveDocumentDownloadUrl(storedUrl) {
  if (!storedUrl) return null;
  return resolveDisplayUrl(storedUrl, { category: 'documents' }) || storedUrl;
}

async function loadApplicationMeta(applicationId) {
  return db.query(
    `SELECT la.id, la.user_id, la.lead_id, la.loan_account_number,
            la.application_status, la.disbursed_at, la.closed_at, la.created_at,
            la.noc_url, la.settlement_letter_url, la.noc_status, la.noc_eligible_at, la.noc_issued_at,
            u.customer_code, up.full_name, up.pancard, up.city, up.company_name,
            COALESCE(u.mobile, up.mobile) AS mobile
     FROM ${TABLES.LOAN_APPLICATIONS} la
     JOIN ${TABLES.USERS} u ON la.user_id = u.id
     LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = u.id
     WHERE la.id = ?
     LIMIT 1`,
    [applicationId]
  );
}

async function loadCallLogs(userId, applicationId) {
  return db.queryAll(
    `SELECT cl.id, cl.call_status, cl.remarks, cl.recording_url, cl.created_at,
            a.full_name AS admin_name, rd.reference_name
     FROM ${TABLES.CALL_LOGS} cl
     LEFT JOIN ${TABLES.ADMINS} a ON a.id = cl.admin_id
     LEFT JOIN ${TABLES.REFERENCE_DETAILS} rd ON rd.id = cl.reference_id
     WHERE cl.user_id = ? AND (cl.application_id = ? OR cl.application_id IS NULL)
     ORDER BY cl.id DESC
     LIMIT 30`,
    [userId, applicationId]
  );
}

async function loadRepayments(applicationId) {
  return db.queryAll(
    `SELECT id, emi_number, amount, principal_component, interest_component, penalty_component,
            due_date, status, paid_at, payment_mode, utr_number, rejection_reason, created_at
     FROM ${TABLES.REPAYMENTS}
     WHERE loan_application_id = ?
     ORDER BY emi_number ASC`,
    [applicationId]
  );
}

async function loadSettlements(applicationId) {
  return db.queryAll(
    `SELECT sr.*, a1.full_name AS requested_by_name, a2.full_name AS approved_by_name
     FROM tbl_settlement_requests sr
     LEFT JOIN tbl_admins a1 ON sr.requested_by_admin = a1.id
     LEFT JOIN tbl_admins a2 ON sr.approved_by_admin = a2.id
     WHERE sr.loan_application_id = ?
     ORDER BY sr.created_at DESC`,
    [applicationId]
  );
}

async function loadLatestFollowUp(applicationId) {
  const params = [applicationId];
  try {
    return await db.query(
      `SELECT follow_up_status, next_follow_up_date, admin_id, follow_up_type, is_visit_required
       FROM ${TABLES.COLLECTION_FOLLOWUPS}
       WHERE loan_application_id = ?
       ORDER BY id DESC
       LIMIT 1`,
      params
    );
  } catch (err) {
    if (err.code !== 'ER_BAD_FIELD_ERROR') throw err;
    const row = await db.query(
      `SELECT follow_up_status, next_follow_up_date, admin_id, follow_up_type
       FROM ${TABLES.COLLECTION_FOLLOWUPS}
       WHERE loan_application_id = ?
       ORDER BY id DESC
       LIMIT 1`,
      params
    );
    if (row) {
      row.is_visit_required = row.follow_up_type === 'field_visit' ? 1 : 0;
    }
    return row;
  }
}

async function loadCollectionContext(applicationId, repayments = null) {
  const [followUp, overdueFromDb] = await Promise.all([
    loadLatestFollowUp(applicationId),
    repayments
      ? Promise.resolve(null)
      : db.query(
          `SELECT MAX(DATEDIFF(CURDATE(), r.due_date)) AS dpd
           FROM ${TABLES.REPAYMENTS} r
           WHERE r.loan_application_id = ? AND r.status = 'pending' AND r.due_date < CURDATE()`,
          [applicationId]
        ),
  ]);

  let dpd = 0;
  if (repayments) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    for (const r of repayments) {
      if (r.status !== 'pending' || !r.due_date) continue;
      const due = new Date(r.due_date);
      due.setHours(0, 0, 0, 0);
      const days = Math.floor((today - due) / 86400000);
      if (days > dpd) dpd = days;
    }
  } else {
    dpd = Math.max(0, Number(overdueFromDb?.dpd || 0));
  }

  let bucket = null;
  if (dpd > 0) {
    bucket = await db.query(
      `SELECT bucket_code, bucket_name FROM tbl_collection_buckets
       WHERE is_active = 1 AND min_dpd <= ? AND max_dpd >= ?
       LIMIT 1`,
      [dpd, dpd]
    );
  }

  return {
    dpd,
    bucket: bucket ? { code: bucket.bucket_code, name: bucket.bucket_name } : null,
    followUp: followUp
      ? {
          status: followUp.follow_up_status,
          nextFollowUpDate: followUp.next_follow_up_date,
          isVisitRequired: !!followUp.is_visit_required,
          assignedAdminId: followUp.admin_id || null,
        }
      : null,
  };
}

/**
 * Settlement modal outstanding — same part-payment-aware payable as Account 360 header /
 * collectionService.getLoanSettlementDetails (not raw EMI + lump 2%/day on full principal).
 */
function buildSettlementDetailsFromRepayments(meta, repayments, partPayments = []) {
  const unpaid = (repayments || []).filter((r) =>
    ['pending', 'under_review'].includes(String(r.status || '').toLowerCase())
  );

  let totalPrincipal = 0;
  let totalPenalty = 0;
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  for (const rep of unpaid) {
    const principal = parseFloat(rep.amount || 0);
    totalPrincipal += principal;
    let daysOverdue = 0;
    if (rep.due_date) {
      const due = new Date(rep.due_date);
      due.setHours(0, 0, 0, 0);
      daysOverdue = Math.max(0, Math.floor((today - due) / 86400000));
    }
    const realTimePenalty =
      daysOverdue > 0 ? collectionService.calculatePenalty(principal, daysOverdue) : 0;
    totalPenalty += Math.max(parseFloat(rep.penalty_component || 0), realTimePenalty);
  }

  const balance = computeBalanceAfterPartPayments({
    repayments: unpaid,
    partPayments: partPayments || [],
  });

  let principalOutstanding = balance.unpaidBeforeFine;
  let penaltyOutstanding = balance.lateCharge;
  let totalOutstanding = balance.payable;
  // No meaningful part payments — keep gross EMI + max(stored, real-time) penalty
  if (balance.partPaid <= 0.001) {
    principalOutstanding = Math.round(totalPrincipal * 1000) / 1000;
    penaltyOutstanding = Math.round(totalPenalty * 1000) / 1000;
    totalOutstanding = Math.round((totalPrincipal + totalPenalty) * 1000) / 1000;
  }

  return {
    loanApplicationId: meta.id,
    applicationNumber: publicLoanRef(meta),
    borrowerName: meta.full_name,
    mobile: meta.mobile,
    userId: meta.user_id,
    principalOutstanding,
    penaltyOutstanding,
    totalOutstanding,
    contractDue: balance.contractDue,
    partPaid: balance.partPaid,
    unpaidBeforeFine: balance.unpaidBeforeFine,
  };
}

function buildPaymentTimeline(repayments, partPayments, settlements, paymentTypes = new Map()) {
  const items = [];

  for (const r of repayments || []) {
    if (r.status !== 'paid') continue;
    const typeLabel = loanAccountViewService.paymentTypeLabel(
      loanAccountViewService.resolvePaymentType(r, paymentTypes)
    );
    items.push({
      id: `repayment-${r.id}`,
      type: 'repayment',
      date: r.paid_at || r.due_date,
      amount: parseFloat(r.amount || 0) + parseFloat(r.penalty_component || 0),
      description: typeLabel ? `${typeLabel} received` : 'Customer payment received',
      mode: r.payment_mode,
      reference: r.utr_number,
      status: r.status,
    });
  }

  for (const p of partPayments || []) {
    items.push({
      id: `part-payment-${p.id}`,
      type: 'part_payment',
      date: p.payment_date,
      amount: parseFloat(p.amount || 0),
      description: p.remarks || 'Part payment recorded',
      mode: p.payment_mode,
      reference: p.reference_no,
      status: p.status,
      recordedBy: p.recorded_by_name,
    });
  }

  for (const s of settlements || []) {
    if (!['approved', 'settlement_paid', 'completed'].includes(s.status)) continue;
    items.push({
      id: `settlement-${s.id}`,
      type: 'settlement',
      date: s.action_taken_at || s.created_at,
      amount: parseFloat(s.proposed_settlement_amount || 0),
      description: `Settlement ${s.status.replace(/_/g, ' ')}`,
      mode: 'settlement',
      reference: `SETTLE-${s.id}`,
      status: s.status,
    });
  }

  return items.sort((a, b) => new Date(b.date) - new Date(a.date));
}

function buildActions(meta, loanView, settlements, openWaiver = null) {
  const status = meta.application_status;
  const isActive = ['disbursed', 'defaulted'].includes(status);
  const hasOpenSettlement = (settlements || []).some((s) =>
    ['pending_approval', 'approved'].includes(s.status)
  );
  const hasOpenWaiver = Boolean(openWaiver);
  const outstanding = parseFloat(loanView?.summary?.outstanding || 0);

  return {
    canRecordPartPayment: isActive && outstanding > 0,
    canInitiateSettlement: isActive && outstanding > 0 && !hasOpenSettlement && !hasOpenWaiver,
    canRequestPenaltyWaiver: isActive && outstanding > 0 && !hasOpenSettlement && !hasOpenWaiver,
    canApprovePenaltyWaiver: Boolean(openWaiver && openWaiver.status === 'pending_approval'),
    canRecordPenaltyWaiverPayment: Boolean(openWaiver && openWaiver.status === 'approved'),
    canCreatePtp: isActive,
    canAddRemark: true,
    canApproveSettlement: false,
    canRecordSettlementPayment: false,
  };
}

async function composeAccount360(accountRef, staff = {}) {
  let applicationId;
  try {
    applicationId = await resolveApplicationRef(accountRef);
  } catch {
    const err = new Error('Account not found');
    err.statusCode = 404;
    throw err;
  }

  const meta = await loadApplicationMeta(applicationId);
  if (!meta) {
    const err = new Error('Account not found');
    err.statusCode = 404;
    throw err;
  }

  const isLeadOnly = !meta.loan_account_number;

  // Single repayments load shared by SOA / timeline / settlement / DPD
  const repayments = isLeadOnly ? [] : await loadRepayments(applicationId);

  const [
    loanView,
    ptps,
    remarks,
    partPayments,
    settlements,
    callLogs,
    collectionContext,
    paymentTypes,
    penaltyWaivers,
  ] = await Promise.all([
    isLeadOnly
      ? Promise.resolve(null)
      : loanAccountViewService.composeLoanAccountView(applicationId, { emis: repayments }),
    collectionService.getPTPs({ loanApplicationId: applicationId }),
    collectionService.getCollectionRemarks(applicationId),
    partPaymentService.getPartPayments(applicationId),
    loadSettlements(applicationId),
    loadCallLogs(meta.user_id, applicationId),
    loadCollectionContext(applicationId, repayments),
    isLeadOnly
      ? Promise.resolve(new Map())
      : loanAccountViewService.loadPaymentTypesByRepayment(applicationId),
    isLeadOnly
      ? Promise.resolve([])
      : penaltyWaiverService.listWaiversForLoan(applicationId).catch(() => []),
  ]);

  const settlementDetails = isLeadOnly
    ? null
    : buildSettlementDetailsFromRepayments(meta, repayments, partPayments);

  const payableToday = loanView?.payableAsOfToday || null;
  const openWaiver =
    (penaltyWaivers || []).find((w) => ['pending_approval', 'approved'].includes(w.status)) ||
    null;
  const latestWaiver = (penaltyWaivers || [])[0] || null;
  const closurePosture = penaltyWaiverService.computeClosurePosture({
    applicationStatus: meta.application_status,
    hasPartPayments: (partPayments || []).length > 0,
    waiver: openWaiver,
    hasOpenSettlement: (settlements || []).some((s) => s.status === 'pending_approval'),
  });

  const payments = buildPaymentTimeline(repayments, partPayments, settlements, paymentTypes);
  const actions = buildActions(meta, loanView, settlements, openWaiver);

  if ((settlements || []).some((s) => s.status === 'approved')) {
    actions.canRecordSettlementPayment = ['disbursed', 'defaulted'].includes(meta.application_status);
  }
  if ((settlements || []).some((s) => s.status === 'pending_approval')) {
    actions.canApproveSettlement = true;
  }

  const isTerminalClosed = [
    APPLICATION_STATUS.CLOSED,
    APPLICATION_STATUS.CLOSED_WITHOUT_FULL_PENALTY,
    APPLICATION_STATUS.SETTLEMENT_CLOSED,
  ].includes(String(meta.application_status || '').toLowerCase());

  const waiverDetails = latestWaiver
    ? {
        id: latestWaiver.id,
        status: latestWaiver.status,
        originalOutstanding: Number(latestWaiver.outstanding_amount),
        contractDue: Number(latestWaiver.contract_due),
        penaltyAmount: Number(latestWaiver.penalty_amount),
        settlementAmountApproved: Number(latestWaiver.agreed_settlement_amount),
        totalAmountReceived: Number(latestWaiver.amount_received),
        penaltyAmountWaived: Number(latestWaiver.waiver_amount),
        remainingOutstanding: Math.max(
          0,
          Math.round(
            (Number(latestWaiver.agreed_settlement_amount) - Number(latestWaiver.amount_received)) *
              100
          ) / 100
        ),
        reason: latestWaiver.reason,
        approvalReference: latestWaiver.approval_reference,
        approvalProofUrl: resolveDocumentDownloadUrl(latestWaiver.approval_proof_url),
        approvalRemarks: latestWaiver.approval_remarks,
        requestedBy: latestWaiver.requested_by_name || null,
        approvedBy: latestWaiver.approved_by_name || null,
        closedAt: latestWaiver.closed_at || meta.closed_at,
        createdAt: latestWaiver.created_at,
      }
    : null;

  const penaltyWaiversWithProof = (penaltyWaivers || []).map((w) => ({
    ...w,
    approval_proof_url: resolveDocumentDownloadUrl(w.approval_proof_url) || w.approval_proof_url || null,
  }));

  return {
    account: {
      loanAccountNumber: meta.loan_account_number,
      applicationId: meta.id,
      applicationNumber: publicLoanRef(meta),
      leadId: meta.lead_id,
      status: meta.application_status,
      closurePosture,
      disbursedAt: meta.disbursed_at,
      closedAt: meta.closed_at,
      isLeadOnly,
      dpd: collectionContext.dpd,
      bucket: collectionContext.bucket,
      followUp: collectionContext.followUp,
    },
    customer: {
      customerCode: meta.customer_code,
      name: meta.full_name,
      mobile: meta.mobile,
      pan: meta.pancard,
      city: meta.city,
      company: meta.company_name,
      userId: meta.user_id,
    },
    financials: loanView
      ? {
          principal: loanView.summary.loanAmount,
          totalPaid: loanView.summary.totalPaid,
          totalOutstanding: loanView.summary.outstanding,
          nextEmiDue: repayments.find((r) => r.status === 'pending')?.due_date || null,
          prepaidTotal: payableToday?.balance?.partPaid ?? Math.round(
            (partPayments || []).reduce((s, p) => s + Number(p.amount || 0), 0) * 100
          ) / 100,
          partPaymentBalance: payableToday?.balance || null,
          amountPayableAsOfToday: isTerminalClosed ? 0 : payableToday.amount,
          payableLateCharge: isTerminalClosed ? 0 : payableToday.lateCharge,
          payableBasis: payableToday.basis,
          settlementDetails,
          soaSnapshot: loanView.statement,
          summary: loanView.summary,
          disbursement: loanView.disbursement,
          interest: loanView.interest,
        }
      : null,
    ptps: ptps || [],
    settlements: settlements || [],
    penaltyWaivers: penaltyWaiversWithProof,
    penaltyWaiver: waiverDetails,
    closurePosture,
    partPayments: partPayments || [],
    payments,
    repayments: repayments || [],
    collectionRemarks: remarks || [],
    callLogs: callLogs || [],
    noc: String(meta.application_status || '').toLowerCase() === APPLICATION_STATUS.SETTLEMENT_CLOSED
      ? {
          status: 'none',
          closedAt: meta.closed_at,
          eligibleAt: null,
          issuedAt: null,
          downloadUrl: null,
          settlementLetterUrl: resolveDocumentDownloadUrl(meta.settlement_letter_url),
        }
      : {
          status: meta.noc_status || (meta.noc_url ? 'issued' : 'none'),
          closedAt: meta.closed_at,
          eligibleAt: meta.noc_eligible_at,
          issuedAt: meta.noc_issued_at,
          downloadUrl:
            meta.noc_status === 'issued' || meta.noc_url
              ? resolveDocumentDownloadUrl(meta.noc_url)
              : null,
          settlementLetterUrl: resolveDocumentDownloadUrl(meta.settlement_letter_url),
        },
    loanAccountView: loanView,
    actions,
    staffRole: staff?.role_code || staff?.role || null,
  };
}

module.exports = {
  composeAccount360,
  loadApplicationMeta,
};
