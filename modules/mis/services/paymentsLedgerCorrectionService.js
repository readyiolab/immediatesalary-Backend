/**
 * One-shot / ops corrections for Payments Ledger Check errors:
 * duplicate UTR punches and orphan post-closure cash with no source date/UTR.
 */
const db = require('../../../config/database');
const TABLES = require('../../../config/tables');
const { CASH_IN_ENTRY_TYPES_SQL } = require('../../../config/constants');
const { getDbTimestamp } = require('../../../utils/common/helpers');
const ledgerService = require('../../../services/finance/ledgerService');
const collectionPunchService = require('../../collection/services/collectionPunchService');

function normalizeUtr(value) {
  return String(value || '')
    .replace(/\s+/g, '')
    .toUpperCase();
}

async function findLoanByAccount(loanAccount) {
  const lan = String(loanAccount || '').trim();
  if (!lan) return null;
  return db.query(
    `SELECT id, loan_account_number, application_status, contract_repayment_amount, closed_at, user_id
     FROM ${TABLES.LOAN_APPLICATIONS}
     WHERE loan_account_number = ?`,
    [lan]
  );
}

/**
 * Cash_At_Bank inflows for a loan with punch / part-pay / repayment mapping.
 */
async function listCashReceipts(loanId) {
  const sql = `
    SELECT
      l.id AS ledgerId,
      l.transaction_id AS transactionId,
      l.debit AS amount,
      l.entry_type AS entryType,
      l.created_at AS createdAt,
      l.description AS description,
      CASE
        WHEN l.transaction_id LIKE 'COLL-PUNCH-%' OR l.transaction_id LIKE 'COLL-PART-%'
             OR l.transaction_id LIKE 'COLL-PREPAY-%' THEN 'punch'
        WHEN l.transaction_id LIKE 'PARTPAY-%' THEN 'part_payment'
        WHEN l.transaction_id LIKE 'REPAY-ADM-%' OR l.transaction_id LIKE 'REPAY-PROOF-%' THEN 'repayment_ext'
        WHEN l.transaction_id LIKE 'REPAY-%' THEN 'repayment'
        ELSE 'ledger'
      END AS sourceType,
      CAST(CASE
        WHEN l.transaction_id LIKE 'COLL-PUNCH-%' OR l.transaction_id LIKE 'COLL-PART-%'
             OR l.transaction_id LIKE 'COLL-PREPAY-%'
          THEN SUBSTRING_INDEX(SUBSTRING_INDEX(l.transaction_id, '-', 3), '-', -1)
        WHEN l.transaction_id LIKE 'PARTPAY-%' OR l.transaction_id LIKE 'REPAY-%'
          THEN SUBSTRING_INDEX(SUBSTRING_INDEX(l.transaction_id, '-', 2), '-', -1)
        ELSE NULL
      END AS UNSIGNED) AS sourceId,
      cp.id AS punchId,
      cp.status AS punchStatus,
      cp.reference_no AS punchReference,
      cp.collection_date AS punchCollectionDate,
      cp.collected_amount AS punchAmount,
      pp.id AS partPaymentId,
      pp.status AS partPaymentStatus,
      pp.reference_no AS partPaymentReference,
      pp.payment_date AS partPaymentDate,
      rp.id AS repaymentId,
      rp.status AS repaymentStatus,
      COALESCE(rp.utr_number, rp.transaction_id) AS repaymentReference,
      COALESCE(rp.payment_date, DATE(rp.paid_at)) AS repaymentDate
    FROM tbl_ledger_entries l
    LEFT JOIN ${TABLES.COLLECTION_PUNCHES} cp
      ON (l.transaction_id LIKE 'COLL-PUNCH-%' OR l.transaction_id LIKE 'COLL-PART-%'
          OR l.transaction_id LIKE 'COLL-PREPAY-%')
     AND cp.id = CAST(SUBSTRING_INDEX(SUBSTRING_INDEX(l.transaction_id, '-', 3), '-', -1) AS UNSIGNED)
    LEFT JOIN tbl_part_payments pp
      ON l.transaction_id LIKE 'PARTPAY-%'
     AND pp.id = CAST(SUBSTRING_INDEX(SUBSTRING_INDEX(l.transaction_id, '-', 2), '-', -1) AS UNSIGNED)
    LEFT JOIN ${TABLES.REPAYMENTS} rp
      ON (l.transaction_id LIKE 'REPAY-%')
     AND rp.id = CAST(SUBSTRING_INDEX(SUBSTRING_INDEX(l.transaction_id, '-', 2), '-', -1) AS UNSIGNED)
    WHERE l.loan_application_id = ?
      AND l.account_name = 'Cash_At_Bank'
      AND l.entry_type IN (${CASH_IN_ENTRY_TYPES_SQL})
      AND l.debit > 0
    ORDER BY COALESCE(cp.collection_date, pp.payment_date, COALESCE(rp.payment_date, DATE(rp.paid_at)), DATE(l.created_at)),
             l.id`;
  return db.queryAll(sql, [loanId]);
}

function receiptUtr(row) {
  if (row.sourceType === 'punch') return row.punchReference;
  if (row.sourceType === 'part_payment') return row.partPaymentReference;
  if (row.sourceType === 'repayment' || row.sourceType === 'repayment_ext') return row.repaymentReference;
  return null;
}

function isAlreadyVoidedSource(row) {
  if (row.sourceType === 'punch') {
    return ['reversed', 'rejected', 'cancelled', 'failed'].includes(String(row.punchStatus || '').toLowerCase());
  }
  if (row.sourceType === 'part_payment') {
    return String(row.partPaymentStatus || '').toLowerCase() === 'reversed';
  }
  return false;
}

async function invalidateReceipt(row, adminId, reason) {
  if (row.sourceType === 'punch' && row.punchId && String(row.punchStatus) === 'approved') {
    return collectionPunchService.reverseApprovedPunch(row.punchId, adminId, reason);
  }

  if (row.sourceType === 'part_payment' && row.partPaymentId) {
    const now = getDbTimestamp();
    await db.update(
      'tbl_part_payments',
      { status: 'reversed', remarks: reason, updated_at: now },
      'id = ? AND status <> ?',
      [row.partPaymentId, 'reversed']
    );
    await ledgerService.voidTransaction(row.transactionId, { reason, adminId });
    return { sourceType: 'part_payment', sourceId: row.partPaymentId, status: 'reversed' };
  }

  // Raw / unmapped ledger cash: soft-void the whole TX so MIS drops the debit.
  await ledgerService.voidTransaction(row.transactionId, { reason, adminId });
  return { sourceType: row.sourceType, transactionId: row.transactionId, status: 'voided' };
}

/**
 * IR000019 — same UTR punched twice. Keep the earliest cash line; reverse the rest.
 */
async function fixDuplicateMadhusudanUtr({ adminId = null, dryRun = false } = {}) {
  const loan = await findLoanByAccount('IR000019');
  if (!loan) {
    return { ok: false, loanAccount: 'IR000019', message: 'Loan not found in this database' };
  }

  const targetNorm = normalizeUtr('6330 4949 68');
  const receipts = await listCashReceipts(loan.id);
  const matches = receipts.filter((r) => normalizeUtr(receiptUtr(r)) === targetNorm && !isAlreadyVoidedSource(r));

  if (matches.length <= 1) {
    return {
      ok: true,
      loanAccount: 'IR000019',
      loanId: loan.id,
      message: matches.length === 1
        ? 'Only one live receipt with this UTR — nothing to reverse'
        : 'No live receipts found for UTR 6330 4949 68',
      kept: matches[0] || null,
      reversed: [],
    };
  }

  const [keep, ...dupes] = matches;
  const reversed = [];
  if (!dryRun) {
    for (const dupe of dupes) {
      reversed.push(
        await invalidateReceipt(
          dupe,
          adminId,
          'Payments Ledger Check: duplicate UTR 6330 4949 68 on IR000019 — reverse duplicate punch'
        )
      );
    }
  } else {
    for (const dupe of dupes) {
      reversed.push({ dryRun: true, ledgerId: dupe.ledgerId, transactionId: dupe.transactionId });
    }
  }

  return {
    ok: true,
    loanAccount: 'IR000019',
    loanId: loan.id,
    message: `Kept ledger ${keep.ledgerId}; ${dryRun ? 'would reverse' : 'reversed'} ${dupes.length} duplicate(s)`,
    kept: {
      ledgerId: keep.ledgerId,
      transactionId: keep.transactionId,
      amount: keep.amount,
      utr: receiptUtr(keep),
    },
    reversed,
  };
}

/**
 * IR000042 — Account 360 (prod) shows Closed Without Full Penalty:
 * ₹5,000 + ₹13,500 part payments, late charge ₹369, CWFP receipt ₹319, waiver ₹50.
 * The ₹319 line is legitimate CWFP cash — never void/invalidate it.
 */
async function fixZameerOrphanLateChargeLine(_options = {}) {
  const loan = await findLoanByAccount('IR000042');
  if (!loan) {
    return { ok: false, loanAccount: 'IR000042', message: 'Loan not found in this database' };
  }

  return {
    ok: true,
    loanAccount: 'IR000042',
    loanId: loan.id,
    message: 'No-op: ₹319 is Closed Without Full Penalty cash per Account 360 — do not void',
    reversed: [],
    decision: 'keep_cwfp_receipt',
    rationale:
      'Production Account 360: Closed without full penalty; Statement credits ₹319 as CWFP received and ₹50 late-charge waiver. Invalidating would break a closed loan.',
  };
}

async function applyPaymentsLedgerCheckFixes(options = {}) {
  const madhusudan = await fixDuplicateMadhusudanUtr(options);
  const zameer = await fixZameerOrphanLateChargeLine(options);
  return { madhusudan, zameer };
}

module.exports = {
  normalizeUtr,
  findLoanByAccount,
  listCashReceipts,
  fixDuplicateMadhusudanUtr,
  fixZameerOrphanLateChargeLine,
  applyPaymentsLedgerCheckFixes,
  invalidateReceipt,
};
