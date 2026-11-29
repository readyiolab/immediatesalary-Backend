/**
 * Structured pre-present validation for eNACH EMI collection.
 * Returns eligibility + exclusion reasons without submitting to the bank.
 */
const db = require('../../../config/database');
const TABLES = require('../../../config/tables');
const moment = require('moment');
const { PENAL_INTEREST_RATE } = require('../../../config/constants');
const easebuzzAutoCollectService = require('../../../services/payment/easebuzzAutoCollectService');
const enachCollectionSettingsService = require('./enachCollectionSettingsService');

const OPEN_REPAYMENT_STATUSES = new Set(['pending', 'overdue', 'under_review']);
const ACTIVE_LOAN_STATUSES = new Set(['disbursed']);
const MANDATE_OK = new Set(['registered', 'authorized', 'active', 'success', 'completed']);
const FAILED_PRESENTMENT = new Set(['failure', 'failed', 'rejected', 'cancelled', 'canceled', 'voided']);

/** SQL fragment: gateway_response looks like a failed/cancelled presentment */
const FAILED_GATEWAY_SQL = `(
  r.gateway_response LIKE '%"failed"%'
  OR r.gateway_response LIKE '%"failure"%'
  OR r.gateway_response LIKE '%"rejected"%'
  OR r.gateway_response LIKE '%"cancelled"%'
  OR r.gateway_response LIKE '%"canceled"%'
  OR r.gateway_response LIKE '%"voided"%'
  OR r.gateway_response LIKE '%presentmentCancelled%'
  OR r.gateway_response LIKE '%"localVoid":true%'
  OR r.gateway_response LIKE '%"localVoid": true%'
)`;

function parseGatewayResponse(raw) {
  if (!raw) return null;
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(raw);
  } catch (_) {
    return null;
  }
}

function hasEbdrMarker(repayment) {
  const txn = String(repayment?.transaction_id || '');
  return txn.startsWith('EBDR') || String(repayment?.payment_gateway || '').toLowerCase() === 'easebuzz';
}

function presentmentLooksFailed(repayment) {
  const gw = parseGatewayResponse(repayment?.gateway_response);
  if (gw?.cancelledAt || gw?.localVoid === true || gw?.presentmentCancelled === true) {
    return true;
  }
  const state = String(
    gw?.details?.status ||
      gw?.response?.data?.status ||
      gw?.cancelStatus ||
      gw?.status ||
      ''
  ).toLowerCase();
  return FAILED_PRESENTMENT.has(state);
}

/**
 * Extract human-readable failure info from stored gateway_response.
 */
function extractPresentmentFailureInfo(repayment) {
  const gw = parseGatewayResponse(repayment?.gateway_response);
  if (!gw && !presentmentLooksFailed(repayment)) {
    return { status: null, reason: null, code: null, statusAtBank: null };
  }

  const details = gw?.details && typeof gw.details === 'object' ? gw.details : {};
  const responseMeta =
    details.response_meta ||
    gw?.response?.data?.response_meta ||
    gw?.response_meta ||
    {};
  const status = String(
    details.status ||
      gw?.response?.data?.status ||
      gw?.cancelStatus ||
      gw?.status ||
      ''
  ).toLowerCase() || null;
  const statusAtBank = String(
    details.status_at_bank || gw?.response?.data?.status_at_bank || ''
  ).trim() || null;
  const code = String(
    responseMeta.code ||
      details.error_code ||
      gw?.error_code ||
      gw?.code ||
      ''
  ).trim() || null;

  let reason = null;
  if (gw?.localVoid === true || gw?.presentmentCancelled === true) {
    reason =
      String(gw?.cancelReason || gw?.reason || '').trim() ||
      'Presentment voided locally (mandate kept)';
  } else {
    reason =
      String(
        responseMeta.description ||
          details.failure_reason ||
          details.error_message ||
          details.bank_message ||
          gw?.failure_reason ||
          gw?.reason ||
          gw?.message ||
          ''
      ).trim() || null;
  }

  if (!reason && statusAtBank) {
    reason = `Bank status: ${statusAtBank}`;
  }
  if (!reason && status && FAILED_PRESENTMENT.has(status)) {
    reason = `Presentment ${status} at provider`;
  }

  return { status, reason, code, statusAtBank };
}

/**
 * Open EBDR presentment = tagged on repayment, EMI still unpaid, not marked failed.
 */
function hasOpenEbdrPresentment(repayment) {
  if (!repayment) return false;
  if (String(repayment.status || '').toLowerCase() === 'paid') return false;
  if (!hasEbdrMarker(repayment)) return false;
  if (String(repayment.transaction_id || '').includes('_CANCELLED')) return false;
  if (presentmentLooksFailed(repayment)) return false;
  return true;
}

function buildDebitBreakdownSync(repayment, mandate, paidSoFar = 0) {
  const regularAmount = Math.round(Number(repayment.amount || 0) * 100) / 100;
  const isOverdue =
    repayment.status === 'overdue' ||
    (repayment.due_date && moment(repayment.due_date).isBefore(moment(), 'day'));
  const storedPenalty = parseFloat(repayment.penalty_component || 0) || 0;
  const daysOverdue =
    isOverdue && repayment.due_date
      ? Math.max(0, moment().startOf('day').diff(moment(repayment.due_date).startOf('day'), 'days'))
      : 0;
  const realtimePenalty = isOverdue
    ? Math.round(regularAmount * (PENAL_INTEREST_RATE || 0.02) * daysOverdue * 100) / 100
    : 0;
  const penaltyAmount = Math.max(storedPenalty, realtimePenalty);
  const paid = Math.round(Number(paidSoFar || 0) * 100) / 100;
  const outstanding = Math.round((regularAmount + penaltyAmount - paid) * 100) / 100;
  const debitAmount = Math.max(0, outstanding);
  const mandateMax = Math.max(0, Math.round(Number(mandate?.mandate_amount || 0) * 100) / 100);
  const remainingCapacity =
    mandateMax > 0 ? Math.round((mandateMax - debitAmount) * 100) / 100 : null;

  return {
    regularAmount,
    penaltyAmount,
    paidSoFar: paid,
    outstanding,
    debitAmount,
    mandateMax,
    remainingCapacity,
    daysOverdue,
    isOverdue: Boolean(isOverdue),
    dueDate: repayment.due_date || null,
  };
}

/**
 * Pure eligibility evaluation when repayment/loan/mandate/credits are already loaded.
 */
function evaluateFromContext({
  repayment,
  loan = null,
  mandate = null,
  paidSoFar = 0,
  successPay = null,
  settings,
  options = {},
}) {
  const exclusions = [];
  if (!repayment) {
    return {
      eligible: false,
      repaymentId: null,
      exclusions: [{ code: 'NOT_FOUND', reason: 'Repayment not found' }],
      debitAmount: 0,
      expectedDebitDate: null,
      breakdown: null,
      presentmentStatus: 'not_found',
      presentmentFailureReason: null,
      presentmentFailureCode: null,
      statusAtBank: null,
    };
  }

  const repaymentId = Number(repayment.id || repayment.repayment_id);
  const loanStatus = String(loan?.application_status || repayment.application_status || '').toLowerCase();
  if (!loanStatus || !ACTIVE_LOAN_STATUSES.has(loanStatus)) {
    exclusions.push({
      code: 'LOAN_NOT_ACTIVE',
      reason: `Loan is ${loanStatus || 'missing'} — only disbursed loans can be presented`,
    });
  }
  if (['closed', 'closed_without_full_penalty', 'settlement_closed', 'defaulted', 'rejected'].includes(loanStatus)) {
    exclusions.push({
      code: 'LOAN_SETTLED',
      reason: `Loan is ${loanStatus}`,
    });
  }

  const repayStatus = String(repayment.status || repayment.repayment_status || '').toLowerCase();
  const repaymentForGuards = {
    ...repayment,
    status: repayStatus,
    transaction_id: repayment.transaction_id,
    payment_gateway: repayment.payment_gateway,
    gateway_response: repayment.gateway_response,
  };

  if (repayStatus === 'paid') {
    exclusions.push({ code: 'ALREADY_PAID', reason: 'EMI is already paid' });
  } else if (!OPEN_REPAYMENT_STATUSES.has(repayStatus)) {
    exclusions.push({
      code: 'EMI_NOT_OUTSTANDING',
      reason: `EMI status is ${repayStatus}`,
    });
  }

  const mandateStatus = String(mandate?.status || repayment.mandate_status || '').toLowerCase();
  if (!mandate || !MANDATE_OK.has(mandateStatus)) {
    exclusions.push({
      code: 'MANDATE_INACTIVE',
      reason: mandate ? `Mandate is ${mandateStatus}` : 'No registered e-mandate for this loan',
    });
  }

  const breakdown = buildDebitBreakdownSync(
    { ...repayment, status: repayStatus, amount: repayment.amount, due_date: repayment.due_date },
    mandate,
    paidSoFar
  );
  if (!(breakdown.debitAmount > 0)) {
    exclusions.push({
      code: 'NOTHING_DUE',
      reason: breakdown.paidSoFar > 0
        ? 'Nothing left after partial payments'
        : 'Nothing left to collect on this EMI',
    });
  }

  if (breakdown.mandateMax > 0 && breakdown.debitAmount > breakdown.mandateMax) {
    exclusions.push({
      code: 'OVER_MANDATE_CAP',
      reason: `Debit ₹${breakdown.debitAmount} exceeds mandate ceiling ₹${breakdown.mandateMax}`,
    });
  }

  if (
    settings?.max_presentation_amount != null &&
    breakdown.debitAmount > Number(settings.max_presentation_amount)
  ) {
    exclusions.push({
      code: 'OVER_MAX_PRESENTATION',
      reason: `Debit ₹${breakdown.debitAmount} exceeds configured max presentation ₹${settings.max_presentation_amount}`,
    });
  }

  let presentmentStatus = 'not_presented';
  if (hasOpenEbdrPresentment(repaymentForGuards)) {
    presentmentStatus = 'pending_bank_confirmation';
    if (!options.allowOpenPresentment) {
      exclusions.push({
        code: 'PRESENTMENT_PENDING',
        reason: 'An eNACH presentment is already pending bank confirmation for this EMI',
      });
    }
  } else if (hasEbdrMarker(repaymentForGuards) && presentmentLooksFailed(repaymentForGuards)) {
    presentmentStatus = 'failed';
  } else if (repayStatus === 'paid' && hasEbdrMarker(repaymentForGuards)) {
    presentmentStatus = 'debited_or_paid';
  }

  if (successPay?.id && repayStatus !== 'paid') {
    exclusions.push({
      code: 'SUCCESSFUL_PAYMENT_EXISTS',
      reason: 'A successful payment transaction already exists for this EMI',
    });
  }

  const expectedDebitDate = easebuzzAutoCollectService.resolvePresentmentDate(repayment.due_date);
  const failureInfo =
    presentmentStatus === 'failed'
      ? extractPresentmentFailureInfo(repaymentForGuards)
      : { status: null, reason: null, code: null, statusAtBank: null };

  const seen = new Set();
  const uniqueExclusions = [];
  for (const ex of exclusions) {
    if (seen.has(ex.code)) continue;
    seen.add(ex.code);
    uniqueExclusions.push(ex);
  }

  return {
    eligible: uniqueExclusions.length === 0,
    repaymentId,
    loanApplicationId: repayment.loan_application_id,
    loanAccountNumber: loan?.loan_account_number || repayment.loan_account_number || loan?.lead_id || repayment.lead_id || null,
    userId: repayment.user_id,
    dueDate: repayment.due_date,
    emiNumber: repayment.emi_number,
    repaymentStatus: repayStatus,
    mandateStatus: mandateStatus || null,
    umrn: mandate?.umrn || repayment.umrn || null,
    debitAmount: breakdown.debitAmount,
    expectedDebitDate,
    breakdown,
    presentmentStatus,
    presentmentFailureReason: failureInfo.reason,
    presentmentFailureCode: failureInfo.code,
    statusAtBank: failureInfo.statusAtBank,
    exclusions: uniqueExclusions,
  };
}

async function evaluateRepaymentEligibility(repaymentId, options = {}) {
  const settings = options.settings || (await enachCollectionSettingsService.getSettings());

  const repayment = await db.select(TABLES.REPAYMENTS, '*', 'id = ?', [repaymentId]);
  if (!repayment) {
    return evaluateFromContext({ repayment: null, settings, options });
  }

  const loan = await db.select(
    TABLES.LOAN_APPLICATIONS,
    'id, application_status, user_id, loan_account_number, lead_id',
    'id = ?',
    [repayment.loan_application_id]
  );

  const mandateService = require('./mandateService');
  const mandate = await mandateService.getMandateByApplication(repayment.loan_application_id);

  const partPaymentService = require('../../loan/services/repayment/partPaymentService');
  const paidSoFar = await partPaymentService.getPartialCreditForRepayment(repayment);

  const successPay = await db.query(
    `SELECT id, txn_type, merchant_txnid, status
     FROM ${TABLES.PAYMENT_TRANSACTIONS}
     WHERE repayment_id = ? AND status = 'success'
     ORDER BY id DESC LIMIT 1`,
    [repaymentId]
  );

  return evaluateFromContext({
    repayment,
    loan,
    mandate,
    paidSoFar,
    successPay,
    settings,
    options,
  });
}

/**
 * Prefetch part-payment credits for many repayments (earliest open EMI per loan only).
 */
async function prefetchPartialCredits(rows) {
  const loanIds = [
    ...new Set(
      (rows || [])
        .map((r) => Number(r.loan_application_id))
        .filter((id) => Number.isFinite(id) && id > 0)
    ),
  ];
  const creditByRepaymentId = new Map();
  if (!loanIds.length) return creditByRepaymentId;

  const placeholders = loanIds.map(() => '?').join(',');
  const openRows = await db.queryAll(
    `SELECT id, loan_application_id, due_date
     FROM ${TABLES.REPAYMENTS}
     WHERE loan_application_id IN (${placeholders})
       AND status IN ('pending', 'overdue', 'under_review')
     ORDER BY loan_application_id ASC, due_date ASC, id ASC`,
    loanIds
  );
  const earliestByLoan = new Map();
  for (const row of openRows || []) {
    const lid = Number(row.loan_application_id);
    if (!earliestByLoan.has(lid)) earliestByLoan.set(lid, Number(row.id));
  }

  const unallocRows = await db.queryAll(
    `SELECT loan_application_id,
            COALESCE(SUM(GREATEST(amount - COALESCE(allocated_amount, 0), 0)), 0) AS unallocated
     FROM tbl_part_payments
     WHERE loan_application_id IN (${placeholders})
       AND status <> 'reversed'
     GROUP BY loan_application_id`,
    loanIds
  );
  const unallocByLoan = new Map();
  for (const row of unallocRows || []) {
    unallocByLoan.set(
      Number(row.loan_application_id),
      Math.round(Number(row.unallocated || 0) * 100) / 100
    );
  }

  for (const row of rows || []) {
    const rid = Number(row.repayment_id || row.id);
    const lid = Number(row.loan_application_id);
    const earliest = earliestByLoan.get(lid);
    creditByRepaymentId.set(
      rid,
      earliest && earliest === rid ? unallocByLoan.get(lid) || 0 : 0
    );
  }
  return creditByRepaymentId;
}

async function prefetchSuccessPayments(repaymentIds) {
  const ids = [...new Set((repaymentIds || []).map(Number).filter((id) => id > 0))];
  const byId = new Map();
  if (!ids.length) return byId;
  const placeholders = ids.map(() => '?').join(',');
  const rows = await db.queryAll(
    `SELECT id, repayment_id, txn_type, merchant_txnid, status
     FROM ${TABLES.PAYMENT_TRANSACTIONS}
     WHERE repayment_id IN (${placeholders}) AND status = 'success'
     ORDER BY id DESC`,
    ids
  );
  for (const row of rows || []) {
    const rid = Number(row.repayment_id);
    if (!byId.has(rid)) byId.set(rid, row);
  }
  return byId;
}

/**
 * Batch eligibility for dues list rows (already joined with mandate + loan fields).
 * Avoids N+1 by prefetching part credits and success payments in bulk.
 */
async function evaluateRepaymentEligibilityBatch(rows = [], options = {}) {
  const settings = options.settings || (await enachCollectionSettingsService.getSettings());
  if (!rows.length) return [];

  const [creditByRepaymentId, successByRepaymentId] = await Promise.all([
    prefetchPartialCredits(rows),
    prefetchSuccessPayments(rows.map((r) => r.repayment_id || r.id)),
  ]);

  return rows.map((row) => {
    const repaymentId = Number(row.repayment_id || row.id);
    const repayment = {
      id: repaymentId,
      repayment_id: repaymentId,
      emi_number: row.emi_number,
      amount: row.amount,
      due_date: row.due_date,
      status: row.repayment_status || row.status,
      repayment_status: row.repayment_status || row.status,
      transaction_id: row.transaction_id,
      payment_gateway: row.payment_gateway,
      payment_mode: row.payment_mode,
      paid_at: row.paid_at,
      gateway_response: row.gateway_response,
      penalty_component: row.penalty_component,
      loan_application_id: row.loan_application_id,
      user_id: row.user_id,
      application_status: row.application_status,
      loan_account_number: row.loan_account_number,
      lead_id: row.lead_id,
      mandate_status: row.mandate_status,
      umrn: row.umrn,
    };
    const loan = {
      id: row.loan_application_id,
      application_status: row.application_status,
      loan_account_number: row.loan_account_number,
      lead_id: row.lead_id,
      user_id: row.user_id,
    };
    const mandate =
      row.mandate_status || row.umrn || row.mandate_amount || row.nach_txn_id
        ? {
            status: row.mandate_status,
            umrn: row.umrn,
            mandate_amount: row.mandate_amount,
            nach_txn_id: row.nach_txn_id,
          }
        : null;

    return evaluateFromContext({
      repayment,
      loan,
      mandate,
      paidSoFar: creditByRepaymentId.get(repaymentId) || 0,
      successPay: successByRepaymentId.get(repaymentId) || null,
      settings,
      options,
    });
  });
}

async function evaluateMany(repaymentIds = [], options = {}) {
  const settings = options.settings || (await enachCollectionSettingsService.getSettings());
  if (!repaymentIds.length) return [];

  const ids = repaymentIds.map(Number).filter((id) => id > 0);
  const placeholders = ids.map(() => '?').join(',');
  const rows = await db.queryAll(
    `SELECT r.id AS repayment_id, r.emi_number, r.amount, r.due_date, r.status AS repayment_status,
            r.transaction_id, r.payment_gateway, r.payment_mode, r.paid_at, r.gateway_response,
            r.penalty_component, r.user_id, r.loan_application_id,
            la.loan_account_number, la.lead_id, la.application_status,
            m.status AS mandate_status, m.umrn, m.mandate_amount, m.nach_txn_id
     FROM ${TABLES.REPAYMENTS} r
     LEFT JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = r.loan_application_id
     LEFT JOIN ${TABLES.MANDATE_REGISTRATIONS} m
       ON m.id = (
         SELECT m2.id FROM ${TABLES.MANDATE_REGISTRATIONS} m2
         WHERE m2.loan_application_id = r.loan_application_id
         ORDER BY m2.id DESC LIMIT 1
       )
     WHERE r.id IN (${placeholders})`,
    ids
  );
  const byId = new Map((rows || []).map((r) => [Number(r.repayment_id), r]));
  const ordered = ids.map((id) => byId.get(id)).filter(Boolean);
  const results = await evaluateRepaymentEligibilityBatch(ordered, { ...options, settings });
  const resultById = new Map(results.map((r) => [Number(r.repaymentId), r]));
  return ids.map(
    (id) =>
      resultById.get(id) ||
      evaluateFromContext({ repayment: null, settings, options })
  );
}

module.exports = {
  evaluateRepaymentEligibility,
  evaluateRepaymentEligibilityBatch,
  evaluateMany,
  evaluateFromContext,
  extractPresentmentFailureInfo,
  hasOpenEbdrPresentment,
  hasEbdrMarker,
  presentmentLooksFailed,
  OPEN_REPAYMENT_STATUSES,
  FAILED_GATEWAY_SQL,
};
