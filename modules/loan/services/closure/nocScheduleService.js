/**
 * Delayed NOC issuance — scheduled 3 days after loan closure.
 * Generates a real A4 NOC PDF, uploads to S3, and stores noc_url.
 */
const moment = require('moment');
const db = require('../../../../config/database');
const TABLES = require('../../../../config/tables');
const { getDbTimestamp } = require('../../../../utils/common/helpers');
const notificationService = require('../../../../services/notification/notificationService');
const { publicLoanRef } = require('../../../../utils/identity/customerIdentity');
const { generatePdfFromHtml } = require('../../../../services/infra/pdfService');
const s3Service = require('../../../../services/infra/s3Service');
const { buildNocCertificateHtml } = require('../../../../templates/nocCertificateTemplate');

const NOC_DELAY_DAYS = 3;

function formatInDate(value) {
  if (!value) return '—';
  return moment(value).format('DD MMM YYYY');
}

function formatAmount(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '0.00';
  return n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function buildNocNumber(loan, issueDate = new Date()) {
  const ref = String(loan.loan_account_number || loan.lead_id || loan.id || 'UNKNOWN')
    .replace(/[^\w-]/g, '')
    .toUpperCase();
  const ymd = moment(issueDate).format('YYYYMMDD');
  return `NOC/${ref}/${ymd}`;
}

/** @deprecated Placeholder URL — kept for tests / backwards compatibility. Prefer generateAndStoreNocPdf. */
function buildNocUrl(loanApplicationId) {
  return `https://loan.lendigomicrocare.com/docs/noc/${loanApplicationId}.pdf`;
}

function buildAddress(profile = {}) {
  const parts = [
    profile.current_address || profile.address,
    profile.city,
    profile.state,
    profile.pincode,
  ]
    .map((p) => (p != null ? String(p).trim() : ''))
    .filter(Boolean);
  return parts.length ? parts.join(', ') : '';
}

/**
 * Mark a closed loan for NOC issuance after the cooling period.
 * Settled loans (settlement_closed) are not eligible for NOC.
 */
async function scheduleNocForClosedLoan(loanApplicationId, options = {}) {
  const loan = await db.select(
    TABLES.LOAN_APPLICATIONS,
    'id, application_status',
    'id = ?',
    [loanApplicationId]
  );
  if (loan && loan.application_status === 'settlement_closed') {
    return { scheduled: false, reason: 'settlement_closed' };
  }

  const closedAt = options.closedAt || getDbTimestamp();
  const eligibleAt = moment(closedAt).add(NOC_DELAY_DAYS, 'days').format('YYYY-MM-DD HH:mm:ss');

  await db.update(
    TABLES.LOAN_APPLICATIONS,
    {
      noc_status: 'scheduled',
      noc_eligible_at: eligibleAt,
      noc_url: null,
      updated_at: getDbTimestamp(),
    },
    'id = ?',
    [loanApplicationId]
  );

  return { scheduled: true, nocEligibleAt: eligibleAt, nocDelayDays: NOC_DELAY_DAYS };
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function round2(value) {
  return Math.round(num(value) * 100) / 100;
}

/**
 * Cash collected for a paid EMI — prefer principal+interest components when set
 * (prepay leaves schedule amount intact / residual amount alone is misleading).
 */
function paidCashFromRepayment(row) {
  const principal = num(row.principal_component);
  const interest = num(row.interest_component);
  const penalty = num(row.penalty_component);
  if (principal > 0.009 || interest > 0.009) {
    return round2(principal + interest + penalty);
  }
  return round2(num(row.amount) + penalty);
}

/**
 * Total collections for NOC "Total amount repaid" — matches Account 360:
 * part payments + non-part-payment EMI/prepay cash (not bare SUM(repayments.amount)).
 */
async function loadClosedPenaltyWaiverCash(loanApplicationId) {
  try {
    const row = await db.query(
      `SELECT amount_received, agreed_settlement_amount
       FROM ${TABLES.PENALTY_WAIVERS}
       WHERE loan_application_id = ? AND status = 'closed'
       ORDER BY id DESC
       LIMIT 1`,
      [loanApplicationId]
    );
    if (!row) return 0;
    return round2(row.amount_received || row.agreed_settlement_amount || 0);
  } catch {
    return 0;
  }
}

async function sumNocCollections(loanApplicationId) {
  const [partRow, emis, waiverCash, waiverTagged] = await Promise.all([
    db.query(
      `SELECT COALESCE(SUM(amount), 0) AS part_paid
       FROM tbl_part_payments
       WHERE loan_application_id = ?
         AND status IN ('recorded', 'allocated')`,
      [loanApplicationId]
    ).catch(() => ({ part_paid: 0 })),
    db.queryAll(
      `SELECT amount, principal_component, interest_component, penalty_component, payment_mode
       FROM ${TABLES.REPAYMENTS}
       WHERE loan_application_id = ? AND status = 'paid'`,
      [loanApplicationId]
    ).catch(() => []),
    loadClosedPenaltyWaiverCash(loanApplicationId),
    db.query(
      `SELECT COALESCE(SUM(amount), 0) AS tagged
       FROM tbl_part_payments
       WHERE loan_application_id = ?
         AND status IN ('recorded', 'allocated')
         AND remarks LIKE '%penalty waiver%'`,
      [loanApplicationId]
    ).catch(() => ({ tagged: 0 })),
  ]);

  const partPaid = round2(partRow?.part_paid);
  if (waiverCash > 0.009) {
    const tagged = round2(waiverTagged?.tagged);
    return round2(partPaid - tagged + waiverCash);
  }

  const hasPartRows = partPaid > 0.009;
  const emiPaid = round2(
    (emis || []).reduce((sum, row) => {
      if (hasPartRows && String(row.payment_mode || '').toLowerCase() === 'part_payment') {
        return sum;
      }
      return sum + paidCashFromRepayment(row);
    }, 0)
  );
  return round2(partPaid + emiPaid);
}

/**
 * Batch version of sumNocCollections for scheduled NOC runs.
 */
async function sumNocCollectionsForLoans(loanIds = []) {
  const ids = [...new Set((loanIds || []).map(Number).filter((id) => Number.isFinite(id) && id > 0))];
  const totals = new Map(ids.map((id) => [id, 0]));
  if (!ids.length) return totals;

  const placeholders = ids.map(() => '?').join(',');
  const [partRows, emiRows, waiverRows, waiverTaggedRows] = await Promise.all([
    db.queryAll(
      `SELECT loan_application_id, COALESCE(SUM(amount), 0) AS part_paid
       FROM tbl_part_payments
       WHERE loan_application_id IN (${placeholders})
         AND status IN ('recorded', 'allocated')
       GROUP BY loan_application_id`,
      ids
    ).catch(() => []),
    db.queryAll(
      `SELECT loan_application_id, amount, principal_component, interest_component,
              penalty_component, payment_mode
       FROM ${TABLES.REPAYMENTS}
       WHERE loan_application_id IN (${placeholders}) AND status = 'paid'`,
      ids
    ).catch(() => []),
    db.queryAll(
      `SELECT loan_application_id, amount_received, agreed_settlement_amount
       FROM ${TABLES.PENALTY_WAIVERS}
       WHERE loan_application_id IN (${placeholders}) AND status = 'closed'
       ORDER BY id DESC`,
      ids
    ).catch(() => []),
    db.queryAll(
      `SELECT loan_application_id, COALESCE(SUM(amount), 0) AS tagged
       FROM tbl_part_payments
       WHERE loan_application_id IN (${placeholders})
         AND status IN ('recorded', 'allocated')
         AND remarks LIKE '%penalty waiver%'
       GROUP BY loan_application_id`,
      ids
    ).catch(() => []),
  ]);

  const partByLoan = new Map();
  for (const row of partRows || []) {
    partByLoan.set(Number(row.loan_application_id), round2(row.part_paid));
  }

  const waiverByLoan = new Map();
  for (const row of waiverRows || []) {
    const loanId = Number(row.loan_application_id);
    if (waiverByLoan.has(loanId)) continue;
    waiverByLoan.set(loanId, round2(row.amount_received || row.agreed_settlement_amount || 0));
  }

  const taggedByLoan = new Map();
  for (const row of waiverTaggedRows || []) {
    taggedByLoan.set(Number(row.loan_application_id), round2(row.tagged));
  }

  const emiByLoan = new Map();
  for (const row of emiRows || []) {
    const loanId = Number(row.loan_application_id);
    if ((waiverByLoan.get(loanId) || 0) > 0.009) continue;
    const hasPart = (partByLoan.get(loanId) || 0) > 0.009;
    if (hasPart && String(row.payment_mode || '').toLowerCase() === 'part_payment') continue;
    emiByLoan.set(loanId, round2((emiByLoan.get(loanId) || 0) + paidCashFromRepayment(row)));
  }

  for (const id of ids) {
    const partPaid = partByLoan.get(id) || 0;
    const waiverCash = waiverByLoan.get(id) || 0;
    if (waiverCash > 0.009) {
      totals.set(id, round2(partPaid - (taggedByLoan.get(id) || 0) + waiverCash));
    } else {
      totals.set(id, round2(partPaid + (emiByLoan.get(id) || 0)));
    }
  }
  return totals;
}

/**
 * Load loan + profile fields needed for the NOC PDF.
 */
async function loadNocLoanContext(loanApplicationId) {
  const loan = await db.query(
    `SELECT
        la.id, la.user_id, la.lead_id, la.loan_account_number,
        la.approved_amount, la.principal_amount, la.disbursement_amount,
        la.closed_at, la.application_status, la.noc_status, la.noc_url,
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

  if (!loan) {
    const err = new Error('Account not found');
    err.statusCode = 404;
    throw err;
  }

  const totalPaid = await sumNocCollections(loanApplicationId);
  return { loan, totalPaid };
}

/**
 * Build template data for the NOC certificate.
 */
function buildNocTemplateData(loan, totalPaid, options = {}) {
  const issuedAt = options.issuedAt || new Date();
  const issueDate = formatInDate(issuedAt);
  const loanAmount =
    loan.approved_amount || loan.principal_amount || loan.disbursement_amount || 0;

  return {
    nocNumber: buildNocNumber(loan, issuedAt),
    issueDate,
    signatureDate: issueDate,
    customerName: loan.full_name || 'Customer',
    customerCode: loan.customer_code || null,
    loanAccountNumber: loan.loan_account_number || null,
    leadId: loan.lead_id || null,
    loanRef: publicLoanRef(loan),
    address: buildAddress(loan),
    loanAmount: formatAmount(loanAmount),
    totalRepaid: formatAmount(totalPaid),
    closedOn: formatInDate(loan.closed_at),
    websiteUrl: 'https://immediatesalary.com',
    signatoryName: process.env.NOC_SIGNATORY_NAME || null,
    signatoryDesignation: process.env.NOC_SIGNATORY_DESIGNATION || 'Authorized Signatory',
    companyLegalName: 'Lendigo Microcare',
    brandName: 'Immediate Salary',
  };
}

/**
 * Generate NOC PDF, upload to S3, return public URL + metadata.
 */
async function generateAndStoreNocPdf(loanOrId, options = {}) {
  const loanId = typeof loanOrId === 'object' ? loanOrId.id : loanOrId;
  const ctx =
    typeof loanOrId === 'object' && loanOrId.user_id
      ? {
          loan: loanOrId,
          totalPaid:
            options.totalPaid != null
              ? Number(options.totalPaid)
              : await sumNocCollections(loanId),
        }
      : await loadNocLoanContext(loanId);

  const { loan, totalPaid } = ctx;
  const issuedAt = options.issuedAt || new Date();
  const templateData = buildNocTemplateData(loan, totalPaid, { issuedAt });
  const html = buildNocCertificateHtml(templateData);
  const pdfBuffer = await generatePdfFromHtml(html);

  if (!pdfBuffer || !pdfBuffer.length) {
    throw new Error('NOC PDF generation returned an empty buffer');
  }

  const refSlug = String(loan.loan_account_number || loan.lead_id || loan.id)
    .replace(/[^\w.-]/g, '_');
  const uploadResult = await s3Service.uploadBuffer(Buffer.from(pdfBuffer), {
    userId: loan.user_id,
    category: 'documents',
    originalName: `NOC_${refSlug}.pdf`,
    contentType: 'application/pdf',
    acl: 'private',
  });

  const nocUrl = uploadResult.url;
  if (!nocUrl) {
    throw new Error('S3 upload did not return a NOC URL');
  }

  return {
    nocUrl,
    nocNumber: templateData.nocNumber,
    s3Key: uploadResult.key,
    totalPaid: Number(totalPaid) || 0,
    templateData,
  };
}

/**
 * Process loans whose NOC eligibility date has passed.
 * On PDF/S3 failure, leave status scheduled so the daily job can retry.
 */
async function processScheduledNocs() {
  const rows = await db.queryAll(
    `SELECT la.id, la.lead_id, la.loan_account_number, la.user_id, la.closed_at,
            la.approved_amount, la.principal_amount, la.disbursement_amount,
            u.email, u.customer_code,
            up.full_name, up.personal_email, up.current_address, up.address,
            up.city, up.state, up.pincode
     FROM ${TABLES.LOAN_APPLICATIONS} la
     JOIN ${TABLES.USERS} u ON la.user_id = u.id
     LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = u.id
     WHERE la.application_status IN ('closed', 'closed_without_full_penalty')
       AND la.noc_status = 'scheduled'
       AND la.noc_eligible_at IS NOT NULL
       AND la.noc_eligible_at <= NOW()
     ORDER BY la.noc_eligible_at ASC
     LIMIT 100`
  );

  const loans = rows || [];
  const paidByLoan = new Map();
  let paidTotalsLoaded = false;
  if (loans.length > 0) {
    try {
      const totals = await sumNocCollectionsForLoans(loans.map((loan) => loan.id));
      for (const [loanId, total] of totals.entries()) {
        paidByLoan.set(loanId, total);
      }
      paidTotalsLoaded = true;
    } catch (err) {
      console.error(
        '[NOC Schedule] Batch collection totals failed; falling back to per-loan totals:',
        err.message
      );
    }
  }

  let issued = 0;
  let failed = 0;
  const errors = [];

  for (const loan of loans) {
    try {
      const options = paidTotalsLoaded
        ? { totalPaid: paidByLoan.get(Number(loan.id)) || 0 }
        : {};
      const generated = await generateAndStoreNocPdf(loan, options);
      const now = getDbTimestamp();

      const updated = await db.update(
        TABLES.LOAN_APPLICATIONS,
        {
          noc_url: generated.nocUrl,
          noc_status: 'issued',
          noc_issued_at: now,
          updated_at: now,
        },
        'id = ? AND noc_status = ?',
        [loan.id, 'scheduled']
      );

      if (!updated || (updated.affected_rows ?? updated.affectedRows ?? 0) === 0) {
        // Another worker may have issued concurrently
        continue;
      }

      const email = loan.personal_email || loan.email;
      if (email) {
        notificationService
          .sendLoanClosureEmail(
            email,
            loan.full_name,
            publicLoanRef(loan),
            generated.totalPaid,
            generated.nocUrl
          )
          .catch((err) => console.error('[NOC Schedule] Closure email failed:', err.message));
      }

      issued += 1;
    } catch (err) {
      failed += 1;
      errors.push({ loanApplicationId: loan.id, error: err.message });
      console.error(`[NOC Schedule] Failed for application ${loan.id}:`, err.message);
      // Leave noc_status = scheduled for retry
    }
  }

  return { issued, failed, errors, processed: loans.length };
}

/**
 * Ops / manual issuance for a specific loan (must be closed unless force=true).
 */
async function issueNocForApplication(loanApplicationId, options = {}) {
  const { loan, totalPaid } = await loadNocLoanContext(loanApplicationId);

  if (options.onlyIfNotIssued && loan.noc_status === 'issued') {
    const err = new Error('NOC has already been issued for this loan');
    err.statusCode = 400;
    throw err;
  }

  if (loan.application_status === 'settlement_closed') {
    const err = new Error('NOC cannot be generated for a settled loan. A settlement letter is issued instead.');
    err.statusCode = 400;
    throw err;
  }

  const nocEligibleStatuses = new Set(['closed', 'closed_without_full_penalty']);
  if (!nocEligibleStatuses.has(String(loan.application_status || '').toLowerCase()) && !options.force) {
    const err = new Error('NOC can only be generated for a fully closed loan');
    err.statusCode = 400;
    throw err;
  }

  const generated = await generateAndStoreNocPdf(loan, { totalPaid });
  const now = getDbTimestamp();

  // PDF generation takes seconds; a double click or the scheduler may issue in the meantime
  const where = options.onlyIfNotIssued
    ? "id = ? AND (noc_status IS NULL OR noc_status <> 'issued')"
    : 'id = ?';
  const updated = await db.update(
    TABLES.LOAN_APPLICATIONS,
    {
      noc_url: generated.nocUrl,
      noc_status: 'issued',
      noc_issued_at: now,
      updated_at: now,
    },
    where,
    [loanApplicationId]
  );

  if (options.onlyIfNotIssued && (updated?.affected_rows ?? updated?.affectedRows ?? 0) === 0) {
    const err = new Error('NOC has already been issued for this loan');
    err.statusCode = 409;
    throw err;
  }

  if (options.sendEmail) {
    const email = loan.personal_email || loan.email;
    if (email) {
      notificationService
        .sendLoanClosureEmail(
          email,
          loan.full_name,
          publicLoanRef(loan),
          generated.totalPaid,
          generated.nocUrl
        )
        .catch((err) => console.error('[NOC Issue] Closure email failed:', err.message));
    }
  }

  return {
    ...generated,
    loanApplicationId,
    loanRef: publicLoanRef(loan),
  };
}

/**
 * Regenerate NOC PDF with corrected collection totals and email the customer.
 * Allowed when the loan is fully closed (not settlement_closed).
 */
async function reissueNocForApplication(loanApplicationId) {
  return issueNocForApplication(loanApplicationId, {
    sendEmail: true,
    onlyIfNotIssued: false,
    force: false,
  });
}

module.exports = {
  NOC_DELAY_DAYS,
  buildNocUrl,
  buildNocNumber,
  buildNocTemplateData,
  scheduleNocForClosedLoan,
  processScheduledNocs,
  generateAndStoreNocPdf,
  issueNocForApplication,
  reissueNocForApplication,
  sumNocCollections,
  sumNocCollectionsForLoans,
  loadNocLoanContext,
};
