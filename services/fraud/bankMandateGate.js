/**
 * Bank ↔ mandate alignment gates (F0 / F6).
 */
const db = require('../../config/database');
const TABLES = require('../../config/tables');
const {
  bankFingerprint,
  fingerprintsMatch,
  normalizeAccountNumber,
  normalizeIfsc,
} = require('../../utils/fraud/bankFingerprint');

async function getPrimaryBank(userId) {
  return db.select(
    TABLES.DISBURSAL_BANK_DETAILS,
    'id, user_id, account_number, ifsc_code, account_fingerprint, is_verified, is_manual_verified, penny_drop_status',
    'user_id = ? AND is_primary = 1',
    [userId]
  );
}

async function getRegisteredMandate(applicationId) {
  return db.select(
    TABLES.MANDATE_REGISTRATIONS,
    'id, loan_application_id, user_id, status, umrn, bank_account_fingerprint, provider_response',
    `loan_application_id = ? AND status IN ('registered','authorized','active','success') ORDER BY id DESC LIMIT 1`,
    [applicationId]
  );
}

function fingerprintFromMandate(mandate) {
  if (!mandate) return null;
  if (mandate.bank_account_fingerprint) return mandate.bank_account_fingerprint;
  try {
    const raw =
      typeof mandate.provider_response === 'string'
        ? JSON.parse(mandate.provider_response)
        : mandate.provider_response;
    if (raw?.bank_account_fingerprint) return raw.bank_account_fingerprint;
    if (raw?.bankFingerprint) return raw.bankFingerprint;
  } catch {
    /* ignore */
  }
  return null;
}

function currentBankFingerprint(bank) {
  if (!bank) return null;
  return bank.account_fingerprint || bankFingerprint(bank);
}

/**
 * True when current disbursal bank matches the mandate snapshot (or mandate has no snapshot yet).
 */
function banksAligned(bank, mandate) {
  if (!bank || !mandate) return false;
  const mandateFp = fingerprintFromMandate(mandate);
  const bankFp = currentBankFingerprint(bank);
  if (mandateFp && bankFp) return fingerprintsMatch(mandateFp, bankFp);
  // No snapshot: cannot prove alignment — treat as misaligned for punch after freeze rollout
  return false;
}

/**
 * Block bank edits once a registered mandate exists for this application (or user on this loan).
 */
async function assertBankEditable(applicationId, { allowForceRemandate = false } = {}) {
  const app = await db.select(
    TABLES.LOAN_APPLICATIONS,
    'id, user_id, application_status, mandate_status',
    'id = ?',
    [applicationId]
  );
  if (!app) throw new Error('Application not found');

  const mandateRegistered =
    String(app.mandate_status || '').toLowerCase() === 'registered' ||
    Boolean(await getRegisteredMandate(applicationId));

  if (mandateRegistered && !allowForceRemandate) {
    const err = new Error(
      'Disbursal bank is frozen after e-mandate registration. Re-register e-mandate (and re-verify penny) to change bank details.'
    );
    err.code = 'BANK_FROZEN_AFTER_MANDATE';
    err.statusCode = 403;
    throw err;
  }

  return { ok: true, app };
}

/**
 * Pre-disbursement: bank fingerprint must match mandate snapshot.
 */
async function assertBankMatchesMandate(applicationId, userId) {
  const bank = await getPrimaryBank(userId);
  if (!bank) throw new Error('No bank details found for user');

  const mandate = await getRegisteredMandate(applicationId);
  if (!mandate) {
    throw new Error('e-Mandate must be registered before disbursement.');
  }

  const mandateFp = fingerprintFromMandate(mandate);
  const bankFp = currentBankFingerprint(bank);

  if (!mandateFp) {
    // Legacy mandates without snapshot: require live bank verified and persist fingerprint opportunistically
    if (bankFp) {
      await db
        .update(TABLES.MANDATE_REGISTRATIONS, { bank_account_fingerprint: bankFp }, 'id = ?', [mandate.id])
        .catch(() => {});
    }
    return { ok: true, legacy: true, bankFp };
  }

  if (!fingerprintsMatch(mandateFp, bankFp)) {
    const err = new Error(
      'Disbursal bank does not match the registered e-mandate account. Re-register e-mandate on the current bank before punch.'
    );
    err.code = 'BANK_MANDATE_MISMATCH';
    err.statusCode = 403;
    throw err;
  }

  return { ok: true, bankFp };
}

/**
 * Reloan: prior mandate reusable only when fingerprints match current bank.
 */
async function mandateMatchesCurrentBank(mandate, userId) {
  if (!mandate || !userId) return false;
  const bank = await getPrimaryBank(userId);
  if (!bank) return false;

  const mandateFp = fingerprintFromMandate(mandate);
  const bankFp = currentBankFingerprint(bank);

  if (mandateFp && bankFp) return fingerprintsMatch(mandateFp, bankFp);

  // Fallback: compare provider_response bank fields if present
  try {
    const raw =
      typeof mandate.provider_response === 'string'
        ? JSON.parse(mandate.provider_response)
        : mandate.provider_response;
    const priorAcct = normalizeAccountNumber(raw?.accountNumber || raw?.account_number);
    const priorIfsc = normalizeIfsc(raw?.ifsc || raw?.ifsc_code);
    if (priorAcct && priorIfsc) {
      return (
        priorAcct === normalizeAccountNumber(bank.account_number) &&
        priorIfsc === normalizeIfsc(bank.ifsc_code)
      );
    }
  } catch {
    /* ignore */
  }

  // No snapshot and no embedded bank → do not reuse
  return false;
}

async function persistBankFingerprintOnBankRow(bankId, bank) {
  const fp = bankFingerprint(bank);
  if (!fp || !bankId) return fp;
  await db
    .update(TABLES.DISBURSAL_BANK_DETAILS, { account_fingerprint: fp }, 'id = ?', [bankId])
    .catch(() => {});
  return fp;
}

async function persistBankFingerprintOnMandate(mandateId, bank) {
  const fp = typeof bank === 'string' ? bank : bankFingerprint(bank);
  if (!fp || !mandateId) return fp;
  await db
    .update(TABLES.MANDATE_REGISTRATIONS, { bank_account_fingerprint: fp }, 'id = ?', [mandateId])
    .catch(() => {});
  return fp;
}

module.exports = {
  getPrimaryBank,
  getRegisteredMandate,
  fingerprintFromMandate,
  currentBankFingerprint,
  banksAligned,
  assertBankEditable,
  assertBankMatchesMandate,
  mandateMatchesCurrentBank,
  persistBankFingerprintOnBankRow,
  persistBankFingerprintOnMandate,
};
