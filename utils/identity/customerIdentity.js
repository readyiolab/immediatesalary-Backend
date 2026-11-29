const crypto = require('crypto');
const db = require('../../config/database');
const TABLES = require('../../config/tables');
const config = require('../../config/dotenvConfig');

const LOAN_ACCOUNT_ISSUE_STATUSES = [
  'approved',
  'offer_sent',
  'offer_accepted',
  'video_declaration_pending',
  'video_declaration_submitted',
  'video_declaration_rejected',
  'esign_pending',
  'esign_completed',
  'mandate_pending',
  'payment_pending',
  'disbursed',
  'closed',
  'defaulted',
  'settled',
];

function padSeq(seq, size = 6) {
  const n = Number(seq) || 0;
  return String(n).padStart(Math.max(size, String(n).length), '0');
}

function formatCustomerCode(n) {
  return `CUS${String(n).padStart(6, '0')}`;
}

function formatLeadId(seq) {
  return `LM${padSeq(seq)}`;
}

function formatLoanAccountNumber(seq, prefix = config.loanAccountPrefix || 'IR') {
  return `${prefix}${padSeq(seq)}`;
}

function normalizeAadhaarDigits(value) {
  return String(value || '').replace(/\D/g, '');
}

function hashAadhaar(aadhaar) {
  const digits = normalizeAadhaarDigits(aadhaar);
  if (digits.length !== 12) return null;
  return crypto.createHash('sha256').update(digits).digest('hex');
}

function isPanQuery(value) {
  return /^[A-Z]{5}[0-9]{4}[A-Z]$/i.test(String(value || '').trim());
}

function isCustomerCodeQuery(value) {
  return /^CUS\d{6,}$/i.test(String(value || '').trim());
}

function isLeadIdQuery(value) {
  return /^(CUS\d{6,}-LM\d{2,}|LM\d{6,})$/i.test(String(value || '').trim());
}

function isLoanAccountQuery(value) {
  return /^(CUS\d{6,}-LA\d{2,}|LAN\d+|IR\d+|IR[A-Z0-9]+)$/i.test(String(value || '').trim());
}

async function nextSequence(sequenceKey) {
  await db.query(
    `INSERT INTO ${TABLES.IDENTIFIER_SEQUENCES} (sequence_key, current_value)
     VALUES (?, LAST_INSERT_ID(1))
     ON DUPLICATE KEY UPDATE current_value = LAST_INSERT_ID(current_value + 1)`,
    [sequenceKey]
  );
  const row = await db.query('SELECT LAST_INSERT_ID() AS seq');
  return Number(row?.seq || 0);
}

function isCustomerHistoryQuery(value) {
  return isPanQuery(value) || isCustomerCodeQuery(value) || isLeadIdQuery(value) || isLoanAccountQuery(value);
}

async function nextCustomerCode() {
  const row = await db.query(
    `SELECT MAX(CAST(SUBSTRING(customer_code, 4) AS UNSIGNED)) AS max_n
     FROM ${TABLES.USERS}
     WHERE customer_code LIKE 'CUS%'`
  );
  return formatCustomerCode((Number(row?.max_n) || 0) + 1);
}

async function ensureCustomerCode(userId) {
  const user = await db.select(TABLES.USERS, 'id, customer_code', 'id = ?', [userId]);
  if (!user) throw new Error('User not found');
  if (user.customer_code) return user.customer_code;

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const code = await nextCustomerCode();
    try {
      await db.update(TABLES.USERS, { customer_code: code }, 'id = ? AND (customer_code IS NULL OR customer_code = \'\')', [userId]);
      const refreshed = await db.select(TABLES.USERS, 'customer_code', 'id = ?', [userId]);
      if (refreshed?.customer_code) return refreshed.customer_code;
    } catch (err) {
      if (err.code !== 'ER_DUP_ENTRY') throw err;
    }
  }
  throw new Error('Unable to allocate Customer ID');
}

async function assignLeadIds(userId, applicationId) {
  const customerCode = await ensureCustomerCode(userId);
  const existing = await db.select(
    TABLES.LOAN_APPLICATIONS,
    'id, lead_seq, lead_id',
    'id = ?',
    [applicationId]
  );
  if (existing?.lead_id) {
    return {
      customer_code: customerCode,
      lead_seq: existing.lead_seq,
      lead_id: existing.lead_id,
    };
  }

  const row = await db.query(
    `SELECT MAX(lead_seq) AS max_seq FROM ${TABLES.LOAN_APPLICATIONS} WHERE user_id = ?`,
    [userId]
  );
  const seq = (Number(row?.max_seq) || 0) + 1;
  const leadId = formatLeadId(await nextSequence('lead_id'));
  await db.update(
    TABLES.LOAN_APPLICATIONS,
    { lead_seq: seq, lead_id: leadId },
    'id = ?',
    [applicationId]
  );
  return { customer_code: customerCode, lead_seq: seq, lead_id: leadId };
}

async function assignLoanAccountNumber(applicationId) {
  const app = await db.query(
    `SELECT la.id, la.user_id, la.lead_seq, la.lead_id, la.loan_account_number, u.customer_code
     FROM ${TABLES.LOAN_APPLICATIONS} la
     JOIN ${TABLES.USERS} u ON u.id = la.user_id
     WHERE la.id = ?`,
    [applicationId]
  );
  if (!app) throw new Error('Application not found');
  if (app.loan_account_number) return app.loan_account_number;

  if (!app.customer_code || !app.lead_seq || !app.lead_id) {
    await assignLeadIds(app.user_id, applicationId);
  }

  const prefix = config.loanAccountPrefix || 'IR';
  let lan = null;
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const seq = await nextSequence('loan_account_number');
    const candidate = formatLoanAccountNumber(seq, prefix);
    const existing = await db.select(TABLES.LOAN_APPLICATIONS, 'id', 'loan_account_number = ?', [candidate]);
    if (!existing) {
      lan = candidate;
      break;
    }
  }
  if (!lan) {
    lan = `${prefix}${padSeq(Date.now() % 100000000, 8)}`;
  }

  await db.update(
    TABLES.LOAN_APPLICATIONS,
    { loan_account_number: lan, loan_account_issued_at: new Date() },
    'id = ?',
    [applicationId]
  );
  return lan;
}

async function bindAadhaarHash(userId, aadhaar) {
  const hash = hashAadhaar(aadhaar);
  if (!hash) return { bound: false };

  const existing = await db.select(TABLES.USERS, 'id, customer_code', 'aadhaar_hash = ? AND id != ?', [hash, userId]);
  if (existing) {
    const err = new Error(
      `This Aadhaar is already registered with Customer ID ${existing.customer_code || existing.id}. Use the existing customer instead of creating a duplicate.`
    );
    err.code = 'AADHAAR_CUSTOMER_EXISTS';
    err.customer_code = existing.customer_code;
    err.existing_user_id = existing.id;
    throw err;
  }

  await db.update(TABLES.USERS, { aadhaar_hash: hash }, 'id = ? AND (aadhaar_hash IS NULL OR aadhaar_hash = \'\')', [userId]);
  return { bound: true, hash };
}

function shouldIssueLoanAccount(status) {
  return LOAN_ACCOUNT_ISSUE_STATUSES.includes(String(status || '').toLowerCase());
}

function publicLoanRef(app = {}) {
  return app.loan_account_number || app.loanAccountNumber || app.lead_id || app.leadId || null;
}

/** External / Digio / mandate reference — prefer stable lead_id */
function digioReferenceId(app = {}, applicationId = null) {
  return (
    app.lead_id ||
    app.leadId ||
    app.loan_account_number ||
    app.loanAccountNumber ||
    (applicationId != null ? `LOAN-${applicationId}` : null)
  );
}

module.exports = {
  padSeq,
  formatCustomerCode,
  formatLeadId,
  formatLoanAccountNumber,
  hashAadhaar,
  isPanQuery,
  isCustomerCodeQuery,
  isLeadIdQuery,
  isLoanAccountQuery,
  isCustomerHistoryQuery,
  ensureCustomerCode,
  assignLeadIds,
  assignLoanAccountNumber,
  bindAadhaarHash,
  shouldIssueLoanAccount,
  publicLoanRef,
  digioReferenceId,
  LOAN_ACCOUNT_ISSUE_STATUSES,
};
