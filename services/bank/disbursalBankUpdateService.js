const db = require('../../config/database');
const TABLES = require('../../config/tables');
const { getDbTimestamp, isValidIFSC, maskAccountNumber } = require('../../utils/common/helpers');
const { validateIFSC } = require('./externalApiService');
const { bankFingerprint } = require('../../utils/fraud/bankFingerprint');
const { assertBankEditable } = require('../fraud/bankMandateGate');

const TERMINAL_STATUSES = ['rejected', 'offer_rejected', 'closed', 'closed_without_full_penalty', 'settlement_closed'];

/**
 * Update IFSC / account number on the applicant's primary disbursal bank row.
 * Changing either field resets penny-drop / manual verification so staff can re-verify.
 * Bank and branch names are refreshed from the IFSC lookup (never typed by staff).
 * `alwaysResetVerification` keeps the Digitap tile's behaviour of unblocking re-verify even on an unchanged save.
 * After e-mandate is registered, edits are frozen unless allowForceRemandate is set.
 */
async function updateDisbursalBankRecord(
  applicationId,
  { ifscCode, accountNumber } = {},
  { alwaysResetVerification = false, allowForceRemandate = false } = {}
) {
  const app = await db.select(TABLES.LOAN_APPLICATIONS, 'id, user_id, application_status', 'id = ?', [applicationId]);
  if (!app) throw new Error('Application not found');
  if (TERMINAL_STATUSES.includes(app.application_status)) {
    throw new Error(
      `This application is in a terminal state (${app.application_status.replace(/_/g, ' ')}) and cannot be modified.`
    );
  }

  // F0: freeze disbursal bank after mandate registered (account/IFSC change would desync UMRN)
  const nextIfsc = String(ifscCode || '').trim();
  const nextAcct = String(accountNumber || '').trim();
  if (nextIfsc || nextAcct) {
    await assertBankEditable(applicationId, { allowForceRemandate });
  }

  const ifsc = String(ifscCode || '').trim().toUpperCase();
  const account = String(accountNumber || '').trim().replace(/\s+/g, '');

  if (!ifsc && !account) {
    throw new Error('Provide IFSC and/or account number to update');
  }
  if (ifsc && !isValidIFSC(ifsc)) {
    throw new Error('Invalid IFSC code format');
  }
  if (account && !/^\d{9,18}$/.test(account)) {
    throw new Error('Account number must be 9–18 digits');
  }

  const bankDetails = await db.select(
    TABLES.DISBURSAL_BANK_DETAILS,
    '*',
    'user_id = ? AND is_primary = 1',
    [app.user_id]
  );
  if (!bankDetails) throw new Error('Bank details not found for this application');

  const ifscChanged = Boolean(ifsc) && ifsc !== String(bankDetails.ifsc_code || '').toUpperCase();
  const accountChanged = Boolean(account) && account !== String(bankDetails.account_number || '');

  const previous = {
    bank_name: bankDetails.bank_name,
    ifsc_code: bankDetails.ifsc_code,
    account_number_masked: bankDetails.account_number_masked,
  };

  const resetVerification = ifscChanged || accountChanged || alwaysResetVerification;

  const updateData = { updated_at: getDbTimestamp() };
  if (resetVerification) {
    Object.assign(updateData, {
      is_verified: 0,
      is_manual_verified: 0,
      verified_by: null,
      penny_drop_status: 'pending',
      penny_drop_ref: null,
      penny_drop_remark: null,
      // Unlock staff re-verify (BLOCKED is set after max failed penny attempts)
      wf_status: 'RETRY_ALLOWED',
      wf_reason_code: null,
      wf_customer_message: null,
      wf_retry_count: 0,
      fuzzy_match_score: null,
      bank_matched_name: null,
    });
  }

  if (ifscChanged) updateData.ifsc_code = ifsc;

  // Also look up an unchanged IFSC so a stale bank name (saved before the IFSC was corrected) gets fixed.
  const effectiveIfsc = ifscChanged ? ifsc : String(bankDetails.ifsc_code || '').trim().toUpperCase();
  let bankNameChanged = false;
  if (effectiveIfsc && isValidIFSC(effectiveIfsc)) {
    let lookup = null;
    try {
      lookup = await validateIFSC(effectiveIfsc);
    } catch (err) {
      if (err.isUserError && ifscChanged) throw new Error('Invalid IFSC code. Please verify and try again.');
      console.warn(`[BankUpdate] IFSC lookup failed for ${effectiveIfsc}:`, err.message);
    }
    if (lookup?.success && lookup.data?.bank) {
      const norm = (v) => String(v || '').trim().toLowerCase();
      bankNameChanged = norm(lookup.data.bank) !== norm(bankDetails.bank_name);
      if (ifscChanged || bankNameChanged) {
        updateData.bank_name = lookup.data.bank;
        updateData.branch_name = lookup.data.branch || null;
      }
    } else if (ifscChanged) {
      const sameBank = String(bankDetails.ifsc_code || '').slice(0, 4).toUpperCase() === ifsc.slice(0, 4);
      if (!sameBank || !bankDetails.bank_name) {
        updateData.bank_name = ifsc.slice(0, 4);
        updateData.branch_name = null;
      }
    }
  }
  if (accountChanged) {
    updateData.account_number = account;
    updateData.account_number_masked = maskAccountNumber(account);
  }

  const nextAccount = accountChanged ? account : bankDetails.account_number;
  const nextIfscCode = ifscChanged ? ifsc : bankDetails.ifsc_code;
  const fp = bankFingerprint({ account_number: nextAccount, ifsc_code: nextIfscCode });
  if (fp && (accountChanged || ifscChanged || !bankDetails.account_fingerprint)) {
    updateData.account_fingerprint = fp;
  }

  const changed = ifscChanged || accountChanged || bankNameChanged;

  if (changed || resetVerification || updateData.account_fingerprint) {
    await db.update(TABLES.DISBURSAL_BANK_DETAILS, updateData, 'id = ?', [bankDetails.id]);
    try {
      const { clearApplicationDetailCache } = require('../../modules/admin/services/applications/applicationCache');
      clearApplicationDetailCache(applicationId);
    } catch (_) {}
  }

  const next = { ...bankDetails, ...updateData };
  const verificationFields = resetVerification
    ? { is_verified: 0, is_manual_verified: 0, penny_drop_status: 'pending', penny_drop_ref: null, penny_drop_remark: null }
    : {
        is_verified: bankDetails.is_verified,
        is_manual_verified: bankDetails.is_manual_verified,
        penny_drop_status: bankDetails.penny_drop_status,
        penny_drop_ref: bankDetails.penny_drop_ref,
        penny_drop_remark: bankDetails.penny_drop_remark,
      };

  return {
    success: true,
    changed,
    bankNameChanged,
    verificationReset: resetVerification,
    userId: app.user_id,
    applicationStatus: app.application_status,
    previous,
    bankDetails: {
      bank_name: next.bank_name,
      branch_name: next.branch_name,
      account_holder_name: next.account_holder_name,
      account_number: next.account_number,
      account_number_masked: next.account_number_masked,
      ifsc_code: next.ifsc_code,
      account_type: next.account_type,
      upi_id: next.upi_id,
      ...verificationFields,
    },
    bank_name: next.bank_name,
    ifsc_code: next.ifsc_code,
    account_number_masked: next.account_number_masked,
    is_verified: verificationFields.is_verified,
    penny_drop_status: verificationFields.penny_drop_status,
  };
}

module.exports = {
  updateDisbursalBankRecord,
};
