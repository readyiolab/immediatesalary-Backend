/**
 * Settlement letter issued immediately when a loan is closed under settlement.
 * A missing email or a later mail failure does not undo the closure.
 *
 * Original amount due = settlement.original_due_amount (outstanding after part payments).
 * Settlement amount collected = settlement receipt.
 * Prior part payments are shown separately — never added into original due.
 */
const moment = require('moment');
const db = require('../../../../config/database');
const TABLES = require('../../../../config/tables');
const { getDbTimestamp } = require('../../../../utils/common/helpers');
const { publicLoanRef } = require('../../../../utils/identity/customerIdentity');
const { generatePdfFromHtml } = require('../../../../services/infra/pdfService');
const s3Service = require('../../../../services/infra/s3Service');
const notificationService = require('../../../../services/notification/notificationService');
const { buildSettlementLetterHtml } = require('../../../../templates/settlementLetterTemplate');

function formatAmount(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '0.00';
  return n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function buildAddress(loan = {}) {
  return [loan.current_address || loan.address, loan.city, loan.state, loan.pincode]
    .map((part) => (part != null ? String(part).trim() : ''))
    .filter(Boolean)
    .join(', ');
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/**
 * @param {{ originalDueNet: number, settlementCash: number, partPaidSum?: number }} input
 * originalDueNet = settlement.original_due_amount (outstanding AFTER part payments — do not add parts again)
 * settlementCash = final settlement receipt against that outstanding
 * partPaidSum = prior part payments (shown separately on the letter; not in original due)
 *
 * Example LAN000032: originalDueNet 8136, settlementCash 8136, partPaidSum 12000
 * → Original due Rs.8,136 · Settlement Rs.8,136 · Parts Rs.12,000
 * → Total amount collected from customer = part payments only Rs.12,000 (not parts+settlement)
 * → Waived Rs.0 (against settlement outstanding)
 */
function buildSettlementLetterAmounts({ originalDueNet, settlementCash, partPaidSum = 0 }) {
  const netDue = Math.max(0, num(originalDueNet));
  const settleCash = Math.max(0, num(settlementCash));
  const parts = Math.round(Math.max(0, num(partPaidSum)) * 100) / 100;
  const originalDue = Math.round(netDue * 100) / 100;
  const totalCollected = Math.round(settleCash * 100) / 100;
  const waiverAmount = Math.max(0, Math.round((originalDue - totalCollected) * 100) / 100);
  // "Total amount collected from customer" = prior part payments only (SOA part-payment credits).
  // Do NOT add settlement cash into this total (LAN000032: 12,000 — not 20,136).
  const collectedFromCustomer = parts;
  return {
    partPaidSum: parts,
    settlementCash: Math.round(settleCash * 100) / 100,
    originalDue,
    totalCollected,
    amountPaid: totalCollected,
    waiverAmount,
    collectedFromCustomer,
    // legacy alias used by callers/tests — same as part payments only
    lifetimeCollected: collectedFromCustomer,
  };
}

async function sumPartPaymentsForLoan(loanApplicationId) {
  try {
    const row = await db.query(
      `SELECT COALESCE(SUM(amount), 0) AS part_paid
       FROM tbl_part_payments
       WHERE loan_application_id = ?
         AND status IN ('recorded', 'allocated')`,
      [loanApplicationId]
    );
    return Math.round(num(row?.part_paid) * 100) / 100;
  } catch {
    return 0;
  }
}

async function loadLoanForLetter(loanApplicationId) {
  const loan = await db.query(
    `SELECT la.id, la.user_id, la.lead_id, la.loan_account_number, la.closed_at,
            la.application_status, la.settlement_letter_url,
            u.email, u.customer_code,
            up.full_name, up.personal_email, up.current_address, up.address,
            up.city, up.state, up.pincode
     FROM ${TABLES.LOAN_APPLICATIONS} la
     JOIN ${TABLES.USERS} u ON la.user_id = u.id
     LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = u.id
     WHERE la.id = ?
     LIMIT 1`,
    [loanApplicationId]
  );
  if (!loan) throw new Error(`Loan application ${loanApplicationId} not found`);
  return loan;
}

async function issueSettlementLetter(loanApplicationId, details = {}) {
  const loan = await loadLoanForLetter(loanApplicationId);

  const issuedAt = new Date();
  const ref = String(loan.loan_account_number || loan.lead_id || loan.id).replace(/[^\w-]/g, '').toUpperCase();

  let amounts;
  if (details.amounts && typeof details.amounts === 'object') {
    amounts = details.amounts;
  } else {
    // originalDue / originalDueNet = outstanding after part payments (settlement request field)
    // settlementCash = final settlement receipt (not total collected)
    const partPaidSum =
      details.partPaidSum != null
        ? num(details.partPaidSum)
        : await sumPartPaymentsForLoan(loanApplicationId);
    const settlementCash =
      details.settlementCash != null
        ? num(details.settlementCash)
        : num(details.amountPaid);
    const originalDueNet =
      details.originalDueNet != null
        ? num(details.originalDueNet)
        : num(details.originalDue);
    amounts = buildSettlementLetterAmounts({
      originalDueNet,
      settlementCash,
      partPaidSum,
    });
  }

  const letterNumber = `STL/${ref}/${moment(issuedAt).format('YYYYMMDD')}`;
  const html = buildSettlementLetterHtml({
    letterNumber,
    issueDate: moment(issuedAt).format('DD MMM YYYY'),
    customerName: loan.full_name || 'Customer',
    address: buildAddress(loan),
    loanAccountNumber: loan.loan_account_number || null,
    loanRef: publicLoanRef(loan),
    originalDue: formatAmount(amounts.originalDue),
    amountSettled: formatAmount(amounts.settlementCash),
    settlementCash: formatAmount(amounts.settlementCash),
    partPaidSum: amounts.partPaidSum > 0 ? formatAmount(amounts.partPaidSum) : null,
    totalCollectedFromCustomer: formatAmount(
      amounts.collectedFromCustomer != null
        ? amounts.collectedFromCustomer
        : amounts.partPaidSum || 0
    ),
    waiver: formatAmount(amounts.waiverAmount),
    signatoryName: process.env.NOC_SIGNATORY_NAME || null,
    signatoryDesignation: process.env.NOC_SIGNATORY_DESIGNATION || 'Authorized Signatory',
  });
  const pdfBuffer = await generatePdfFromHtml(html);
  if (!pdfBuffer || !pdfBuffer.length) {
    throw new Error('Settlement letter PDF generation returned an empty buffer');
  }

  const refSlug = String(loan.loan_account_number || loan.lead_id || loan.id).replace(/[^\w.-]/g, '_');
  const uploadResult = await s3Service.uploadBuffer(Buffer.from(pdfBuffer), {
    userId: loan.user_id,
    category: 'documents',
    originalName: `Settlement_Letter_${refSlug}.pdf`,
    contentType: 'application/pdf',
    acl: 'private',
  });
  const letterUrl = uploadResult.url;
  if (!letterUrl) throw new Error('S3 upload did not return a settlement letter URL');

  await db.update(
    TABLES.LOAN_APPLICATIONS,
    { settlement_letter_url: letterUrl, updated_at: getDbTimestamp() },
    'id = ?',
    [loan.id]
  );

  const email = loan.personal_email || loan.email;
  if (email) {
    notificationService
      .sendSettlementLetterEmail(
        email,
        loan.full_name,
        publicLoanRef(loan),
        amounts.totalCollected,
        amounts.waiverAmount,
        letterUrl
      )
      .catch((err) => console.error('[Settlement letter] Email failed:', err.message));
  }

  return {
    letterUrl,
    letterNumber,
    emailed: Boolean(email),
    amounts,
  };
}

/**
 * Regenerate settlement letter for an already settlement-closed loan
 * using part payments + paid settlement request amounts.
 */
async function reissueSettlementLetter(loanApplicationId) {
  const loan = await loadLoanForLetter(loanApplicationId);
  const status = String(loan.application_status || '').toLowerCase();
  if (status !== 'settlement_closed') {
    const err = new Error('Settlement letter can only be reissued for settlement-closed loans');
    err.statusCode = 400;
    throw err;
  }

  const settlement = await db.query(
    `SELECT id, original_due_amount, proposed_settlement_amount, status
     FROM tbl_settlement_requests
     WHERE loan_application_id = ?
       AND status IN ('settlement_paid', 'completed')
     ORDER BY id DESC
     LIMIT 1`,
    [loanApplicationId]
  );
  if (!settlement) {
    const err = new Error('No paid settlement request found for this loan');
    err.statusCode = 404;
    throw err;
  }

  const partPaidSum = await sumPartPaymentsForLoan(loanApplicationId);
  const settlementCash = num(settlement.proposed_settlement_amount);
  const originalDueNet = num(settlement.original_due_amount);
  const amounts = buildSettlementLetterAmounts({
    originalDueNet,
    settlementCash,
    partPaidSum,
  });

  return issueSettlementLetter(loanApplicationId, { amounts });
}

module.exports = {
  issueSettlementLetter,
  reissueSettlementLetter,
  buildSettlementLetterAmounts,
  sumPartPaymentsForLoan,
};
