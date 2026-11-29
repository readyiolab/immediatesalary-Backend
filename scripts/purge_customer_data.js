/**
 * Safe Customer Purge Script
 * 
 * Safely removes customers and all their associated loan applications,
 * verification data, documents, and audit trails from the database and portal.
 * 
 * Usage:
 *   node scripts/purge_customer_data.js CUS000001 CUS000002             # Dry-run preview (ROLLBACK)
 *   node scripts/purge_customer_data.js CUS000001 CUS000002 --commit    # Permanent deletion (COMMIT)
 */
require('../config/dotenvConfig');
const db = require('../config/database');

let cacheService = null;
let applicationCache = null;
try {
  cacheService = require('../services/infra/cacheService');
} catch (_) {}
try {
  applicationCache = require('../modules/admin/services/applications/applicationCache');
} catch (_) {}

function normalizeCustomerCode(raw) {
  const v = String(raw || '').trim().toUpperCase();
  const m = v.match(/^CUS0*(\d+)$/);
  return m ? `CUS${m[1].padStart(6, '0')}` : v;
}

const args = process.argv.slice(2);
const doCommit = args.includes('--commit');
const rawCustomerArgs = args.filter((a) => !a.startsWith('--'));
const customerCodes = rawCustomerArgs.length > 0
  ? rawCustomerArgs.map(normalizeCustomerCode)
  : ['CUS000001', 'CUS000002'];

async function purgeSingleCustomer(connection, customerCode) {
  console.log('\n' + '='.repeat(70));
  console.log(`PURGING CUSTOMER: ${customerCode}`);
  console.log('='.repeat(70));

  // 1. Resolve User
  const [users] = await connection.query(
    `SELECT u.id, u.customer_code, u.mobile, u.email, up.full_name, up.pancard
     FROM tbl_users u
     LEFT JOIN tbl_user_profiles up ON up.user_id = u.id
     WHERE u.customer_code = ?
        OR u.mobile = ?
        OR u.id IN (
          SELECT user_id FROM tbl_loan_applications
          WHERE lead_id = ? OR loan_account_number = ?
        )`,
    [customerCode, customerCode, customerCode, customerCode]
  );

  if (!users || users.length === 0) {
    console.log(`ℹ️ Customer '${customerCode}' not found in database (already purged or non-existent).`);
    return null;
  }

  const user = users[0];
  const userId = user.id;
  console.log(`Found Customer:`);
  console.log(`  User ID:       ${userId}`);
  console.log(`  Customer Code: ${user.customer_code || 'N/A'}`);
  console.log(`  Name:          ${user.full_name || 'N/A'}`);
  console.log(`  Mobile:        ${user.mobile || 'N/A'}`);
  console.log(`  Email:         ${user.email || 'N/A'}`);
  console.log(`  PAN:           ${user.pancard || 'N/A'}`);

  // 2. Resolve Applications
  const [apps] = await connection.query(
    `SELECT id, lead_id, loan_account_number, application_status, principal_amount, created_at
     FROM tbl_loan_applications
     WHERE user_id = ?
     ORDER BY id ASC`,
    [userId]
  );

  console.log(`Found ${apps.length} Loan Application(s):`);
  const appIds = apps.map((a) => a.id);
  apps.forEach((a, i) => {
    console.log(`  [${i + 1}] App ID: ${a.id} | Lead ID: ${a.lead_id} | LAN: ${a.loan_account_number || '—'} | Status: ${a.application_status} | Created: ${a.created_at}`);
  });

  const deletionStats = [];
  const appPlaceholders = appIds.length > 0 ? appIds.map(() => '?').join(',') : null;

  async function execDelete(table, sql, params) {
    try {
      const [result] = await connection.query(sql, params);
      if (result.affectedRows > 0) {
        deletionStats.push({ table, deletedRows: result.affectedRows });
      }
    } catch (err) {
      if (err.code === 'ER_NO_SUCH_TABLE') return;
      throw err;
    }
  }

  // --- APPLICATION-SCOPED TABLES ---
  if (appIds.length > 0) {
    await execDelete('tbl_collection_punches', `DELETE FROM tbl_collection_punches WHERE loan_application_id IN (${appPlaceholders})`, appIds);
    await execDelete('tbl_payment_transactions', `DELETE FROM tbl_payment_transactions WHERE loan_application_id IN (${appPlaceholders}) OR user_id = ?`, [...appIds, userId]);
    await execDelete('tbl_ledger_entries', `DELETE FROM tbl_ledger_entries WHERE loan_application_id IN (${appPlaceholders}) OR user_id = ?`, [...appIds, userId]);
    await execDelete('tbl_disbursements', `DELETE FROM tbl_disbursements WHERE loan_application_id IN (${appPlaceholders})`, appIds);
    await execDelete('tbl_repayments', `DELETE FROM tbl_repayments WHERE loan_application_id IN (${appPlaceholders})`, appIds);
    await execDelete('tbl_mandate_registrations', `DELETE FROM tbl_mandate_registrations WHERE loan_application_id IN (${appPlaceholders}) OR user_id = ?`, [...appIds, userId]);
    await execDelete('tbl_mandates', `DELETE FROM tbl_mandates WHERE loan_application_id IN (${appPlaceholders}) OR user_id = ?`, [...appIds, userId]);
    await execDelete('tbl_esign_documents', `DELETE FROM tbl_esign_documents WHERE loan_application_id IN (${appPlaceholders})`, appIds);
    await execDelete('tbl_video_declarations', `DELETE FROM tbl_video_declarations WHERE loan_application_id IN (${appPlaceholders})`, appIds);
    await execDelete('tbl_digitap_webhook_events', `DELETE FROM tbl_digitap_webhook_events WHERE loan_application_id IN (${appPlaceholders})`, appIds);
    await execDelete('tbl_bre_credit_runs', `DELETE FROM tbl_bre_credit_runs WHERE loan_application_id IN (${appPlaceholders})`, appIds);
    await execDelete('tbl_bre_evaluations', `DELETE FROM tbl_bre_evaluations WHERE loan_application_id IN (${appPlaceholders})`, appIds);
    await execDelete('tbl_aa_consent_sessions', `DELETE FROM tbl_aa_consent_sessions WHERE loan_application_id IN (${appPlaceholders}) OR user_id = ?`, [...appIds, userId]);
    await execDelete('tbl_loan_eligibility_audit_log', `DELETE FROM tbl_loan_eligibility_audit_log WHERE application_id IN (${appPlaceholders})`, appIds);
    await execDelete('tbl_loan_eligibility_assessment', `DELETE FROM tbl_loan_eligibility_assessment WHERE application_id IN (${appPlaceholders})`, appIds);
    await execDelete('tbl_credit_ml_labels', `DELETE FROM tbl_credit_ml_labels WHERE loan_application_id IN (${appPlaceholders})`, appIds);
    await execDelete('tbl_credit_allocation_history', `DELETE FROM tbl_credit_allocation_history WHERE loan_application_id IN (${appPlaceholders})`, appIds);
    await execDelete('tbl_document_remarks', `DELETE FROM tbl_document_remarks WHERE loan_application_id IN (${appPlaceholders})`, appIds);
    await execDelete('tbl_application_other_documents', `DELETE FROM tbl_application_other_documents WHERE loan_application_id IN (${appPlaceholders})`, appIds);
    await execDelete('tbl_uan_verifications', `DELETE FROM tbl_uan_verifications WHERE application_id IN (${appPlaceholders}) OR user_id = ?`, [...appIds, userId]);
    await execDelete('tbl_professional_verifications', `DELETE FROM tbl_professional_verifications WHERE application_id IN (${appPlaceholders}) OR user_id = ?`, [...appIds, userId]);
    await execDelete('tbl_verification_audit_logs', `DELETE FROM tbl_verification_audit_logs WHERE application_id IN (${appPlaceholders}) OR user_id = ?`, [...appIds, userId]);
    await execDelete('tbl_loan_status_history', `DELETE FROM tbl_loan_status_history WHERE loan_application_id IN (${appPlaceholders})`, appIds);
    await execDelete('tbl_application_status_history', `DELETE FROM tbl_application_status_history WHERE application_id IN (${appPlaceholders})`, appIds);
    await execDelete('tbl_application_stage_events', `DELETE FROM tbl_application_stage_events WHERE application_id IN (${appPlaceholders})`, appIds);
    await execDelete('tbl_application_review_rounds', `DELETE FROM tbl_application_review_rounds WHERE application_id IN (${appPlaceholders})`, appIds);
    await execDelete('tbl_application_cam_versions', `DELETE FROM tbl_application_cam_versions WHERE application_id IN (${appPlaceholders})`, appIds);
    await execDelete('tbl_application_cam', `DELETE FROM tbl_application_cam WHERE application_id IN (${appPlaceholders})`, appIds);
    await execDelete('tbl_admin_activity_logs', `DELETE FROM tbl_admin_activity_logs WHERE target_table = 'tbl_loan_applications' AND target_id IN (${appPlaceholders})`, appIds);
  }

  // --- USER-SCOPED TABLES ---
  await execDelete('tbl_cibil_reports', `DELETE FROM tbl_cibil_reports WHERE user_id = ?`, [userId]);
  await execDelete('tbl_bank_statements', `DELETE FROM tbl_bank_statements WHERE user_id = ?`, [userId]);
  await execDelete('tbl_salary_slips', `DELETE FROM tbl_salary_slips WHERE user_id = ?`, [userId]);
  await execDelete('tbl_residence_proofs', `DELETE FROM tbl_residence_proofs WHERE user_id = ?`, [userId]);
  await execDelete('tbl_reference_details', `DELETE FROM tbl_reference_details WHERE user_id = ?`, [userId]);
  await execDelete('tbl_application_steps', `DELETE FROM tbl_application_steps WHERE user_id = ?`, [userId]);
  await execDelete('tbl_call_logs', `DELETE FROM tbl_call_logs WHERE user_id = ?`, [userId]);
  await execDelete('tbl_event_stream', `DELETE FROM tbl_event_stream WHERE user_id = ?`, [userId]);
  await execDelete('tbl_risk_events', `DELETE FROM tbl_risk_events WHERE user_id = ?`, [userId]);
  await execDelete('tbl_idempotency_keys', `DELETE FROM tbl_idempotency_keys WHERE user_id = ?`, [userId]);
  await execDelete('tbl_otps', `DELETE FROM tbl_otps WHERE user_id = ?`, [userId]);
  await execDelete('tbl_refresh_tokens', `DELETE FROM tbl_refresh_tokens WHERE user_id = ?`, [userId]);
  await execDelete('tbl_user_activity_logs', `DELETE FROM tbl_user_activity_logs WHERE user_id = ?`, [userId]);
  await execDelete('tbl_settlement_requests', `DELETE FROM tbl_settlement_requests WHERE user_id = ?`, [userId]);
  await execDelete('tbl_referrals', `DELETE FROM tbl_referrals WHERE referrer_id = ? OR referred_id = ?`, [userId, userId]);
  await execDelete('tbl_disbursal_bank_details', `DELETE FROM tbl_disbursal_bank_details WHERE user_id = ?`, [userId]);
  await execDelete('tbl_user_bank_accounts', `DELETE FROM tbl_user_bank_accounts WHERE user_id = ?`, [userId]);
  await execDelete('tbl_bank_details', `DELETE FROM tbl_bank_details WHERE user_id = ?`, [userId]);
  await execDelete('tbl_ekyc_verifications', `DELETE FROM tbl_ekyc_verifications WHERE user_id = ?`, [userId]);
  await execDelete('tbl_ekyc', `DELETE FROM tbl_ekyc WHERE user_id = ?`, [userId]);
  await execDelete('tbl_pan_verifications', `DELETE FROM tbl_pan_verifications WHERE user_id = ?`, [userId]);
  await execDelete('tbl_selfie_uploads', `DELETE FROM tbl_selfie_uploads WHERE user_id = ?`, [userId]);
  await execDelete('tbl_user_profiles', `DELETE FROM tbl_user_profiles WHERE user_id = ?`, [userId]);
  await execDelete('tbl_admin_activity_logs', `DELETE FROM tbl_admin_activity_logs WHERE target_table = 'tbl_users' AND target_id = ?`, [userId]);

  // Unlink any cases
  await connection.query(`UPDATE tbl_cases SET user_id = NULL WHERE user_id = ?`, [userId]);

  // --- DELETE APPLICATIONS ---
  if (appIds.length > 0) {
    await execDelete('tbl_loan_applications', `DELETE FROM tbl_loan_applications WHERE user_id = ?`, [userId]);
  }

  // --- DELETE USER ---
  await execDelete('tbl_users', `DELETE FROM tbl_users WHERE id = ?`, [userId]);

  console.log(`Deletion Summary for ${customerCode}:`);
  if (deletionStats.length === 0) {
    console.log('  No rows matched for deletion.');
  } else {
    deletionStats.forEach((s) => {
      console.log(`  - ${s.table.padEnd(35)}: ${s.deletedRows} row(s) deleted`);
    });
  }

  return userId;
}

async function main() {
  console.log('='.repeat(70));
  console.log(`CUSTOMER PURGE TOOL`);
  console.log(`TARGETS: ${customerCodes.join(', ')}`);
  console.log(`MODE:    ${doCommit ? '*** LIVE COMMIT (PERMANENT DELETE) ***' : 'DRY RUN (ROLLBACK - NO CHANGES MADE)'}`);
  console.log('='.repeat(70));

  const connection = await db.pool.getConnection();
  try {
    await connection.beginTransaction();

    const purgedUserIds = [];
    for (const code of customerCodes) {
      const uId = await purgeSingleCustomer(connection, code);
      if (uId) purgedUserIds.push(uId);
    }

    if (doCommit) {
      await connection.commit();
      console.log('\n' + '='.repeat(70));
      console.log('SUCCESS: Transaction COMMITTED. All specified customer data permanently deleted.');
      console.log('='.repeat(70));

      try {
        if (cacheService && typeof cacheService.clearPattern === 'function') {
          for (const uId of purgedUserIds) {
            await cacheService.clearPattern(`*${uId}*`);
          }
          await cacheService.clearPattern('*application*');
          await cacheService.clearPattern('*status_count*');
        }
        if (applicationCache && typeof applicationCache.publishInvalidation === 'function') {
          applicationCache.publishInvalidation({ action: 'clearAll' });
        }
        console.log('Cache cleared for purged users and dashboard analytics.');
      } catch (cErr) {
        console.warn('Note: Cache clearing encountered:', cErr.message);
      }
    } else {
      await connection.rollback();
      console.log('\n' + '='.repeat(70));
      console.log('DRY RUN COMPLETE: Transaction ROLLED BACK. Nothing was deleted.');
      console.log('To permanently delete these customer cases, re-run with --commit:');
      console.log(`  node scripts/purge_customer_data.js ${customerCodes.join(' ')} --commit`);
      console.log('='.repeat(70));
    }
  } catch (err) {
    await connection.rollback();
    console.error('\nERROR during purge (rolled back):', err);
  } finally {
    connection.release();
    process.exit(0);
  }
}

main();
