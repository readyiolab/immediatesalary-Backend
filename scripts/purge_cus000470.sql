-- =============================================================================
-- SAFE PURGE SCRIPT FOR CUSTOMER CUS000470 (SHITAL SHASHIKANT KSHIRSAGAR)
-- Includes:
--   Customer ID : CUS000470
--   Leads       : LM000472, LM000446
--   LAN         : LAN000117
-- =============================================================================

-- -----------------------------------------------------------------------------
-- STEP 1: VERIFY TARGET ROWS BEFORE RUNNING
-- -----------------------------------------------------------------------------
SELECT 
  u.id AS user_id,
  u.customer_code,
  u.mobile,
  u.email,
  la.id AS application_id,
  la.lead_id,
  la.loan_account_number,
  la.application_status,
  la.created_at
FROM tbl_users u
LEFT JOIN tbl_loan_applications la ON la.user_id = u.id
WHERE u.customer_code = 'CUS000470'
   OR la.lead_id IN ('LM000472', 'LM000446')
   OR la.loan_account_number = 'LAN000117';

-- -----------------------------------------------------------------------------
-- STEP 2: RESOLVE VARIABLES
-- -----------------------------------------------------------------------------
SET @customer_code = 'CUS000470';
SET @user_id = NULL;

SELECT id INTO @user_id
FROM tbl_users
WHERE customer_code = @customer_code
LIMIT 1;

-- If user_id is null, stop!
SELECT @user_id AS resolved_user_id;

-- -----------------------------------------------------------------------------
-- STEP 3: TRANSACTIONAL DELETION
-- -----------------------------------------------------------------------------
START TRANSACTION;

-- Application-scoped child records
DELETE FROM tbl_collection_punches WHERE loan_application_id IN (SELECT id FROM tbl_loan_applications WHERE user_id = @user_id);
DELETE FROM tbl_payment_transactions WHERE user_id = @user_id OR loan_application_id IN (SELECT id FROM tbl_loan_applications WHERE user_id = @user_id);
DELETE FROM tbl_ledger_entries WHERE user_id = @user_id OR loan_application_id IN (SELECT id FROM tbl_loan_applications WHERE user_id = @user_id);
DELETE FROM tbl_disbursements WHERE loan_application_id IN (SELECT id FROM tbl_loan_applications WHERE user_id = @user_id);
DELETE FROM tbl_repayments WHERE loan_application_id IN (SELECT id FROM tbl_loan_applications WHERE user_id = @user_id);
DELETE FROM tbl_mandates WHERE user_id = @user_id OR loan_application_id IN (SELECT id FROM tbl_loan_applications WHERE user_id = @user_id);
DELETE FROM tbl_esign_documents WHERE loan_application_id IN (SELECT id FROM tbl_loan_applications WHERE user_id = @user_id);
DELETE FROM tbl_video_declarations WHERE loan_application_id IN (SELECT id FROM tbl_loan_applications WHERE user_id = @user_id);
DELETE FROM tbl_digitap_webhook_events WHERE loan_application_id IN (SELECT id FROM tbl_loan_applications WHERE user_id = @user_id);
DELETE FROM tbl_bre_credit_runs WHERE loan_application_id IN (SELECT id FROM tbl_loan_applications WHERE user_id = @user_id);
DELETE FROM tbl_bre_evaluations WHERE loan_application_id IN (SELECT id FROM tbl_loan_applications WHERE user_id = @user_id);
DELETE FROM tbl_aa_consent_sessions WHERE user_id = @user_id OR loan_application_id IN (SELECT id FROM tbl_loan_applications WHERE user_id = @user_id);
DELETE FROM tbl_loan_eligibility_audit_log WHERE application_id IN (SELECT id FROM tbl_loan_applications WHERE user_id = @user_id);
DELETE FROM tbl_loan_eligibility_assessment WHERE application_id IN (SELECT id FROM tbl_loan_applications WHERE user_id = @user_id);
DELETE FROM tbl_credit_ml_labels WHERE loan_application_id IN (SELECT id FROM tbl_loan_applications WHERE user_id = @user_id);
DELETE FROM tbl_credit_allocation_history WHERE loan_application_id IN (SELECT id FROM tbl_loan_applications WHERE user_id = @user_id);
DELETE FROM tbl_document_remarks WHERE loan_application_id IN (SELECT id FROM tbl_loan_applications WHERE user_id = @user_id);
DELETE FROM tbl_application_other_documents WHERE loan_application_id IN (SELECT id FROM tbl_loan_applications WHERE user_id = @user_id);
DELETE FROM tbl_uan_verifications WHERE user_id = @user_id OR application_id IN (SELECT id FROM tbl_loan_applications WHERE user_id = @user_id);
DELETE FROM tbl_professional_verifications WHERE user_id = @user_id OR application_id IN (SELECT id FROM tbl_loan_applications WHERE user_id = @user_id);
DELETE FROM tbl_verification_audit_logs WHERE user_id = @user_id OR application_id IN (SELECT id FROM tbl_loan_applications WHERE user_id = @user_id);
DELETE FROM tbl_loan_status_history WHERE loan_application_id IN (SELECT id FROM tbl_loan_applications WHERE user_id = @user_id);
DELETE FROM tbl_application_status_history WHERE application_id IN (SELECT id FROM tbl_loan_applications WHERE user_id = @user_id);
DELETE FROM tbl_application_stage_events WHERE application_id IN (SELECT id FROM tbl_loan_applications WHERE user_id = @user_id);
DELETE FROM tbl_application_review_rounds WHERE application_id IN (SELECT id FROM tbl_loan_applications WHERE user_id = @user_id);
DELETE FROM tbl_application_cam_versions WHERE application_id IN (SELECT id FROM tbl_loan_applications WHERE user_id = @user_id);
DELETE FROM tbl_application_cam WHERE application_id IN (SELECT id FROM tbl_loan_applications WHERE user_id = @user_id);
DELETE FROM tbl_admin_activity_logs WHERE target_table = 'tbl_loan_applications' AND target_id IN (SELECT id FROM tbl_loan_applications WHERE user_id = @user_id);

-- User-scoped records
DELETE FROM tbl_cibil_reports WHERE user_id = @user_id;
DELETE FROM tbl_bank_statements WHERE user_id = @user_id;
DELETE FROM tbl_salary_slips WHERE user_id = @user_id;
DELETE FROM tbl_residence_proofs WHERE user_id = @user_id;
DELETE FROM tbl_reference_details WHERE user_id = @user_id;
DELETE FROM tbl_application_steps WHERE user_id = @user_id;
DELETE FROM tbl_call_logs WHERE user_id = @user_id;
DELETE FROM tbl_event_stream WHERE user_id = @user_id;
DELETE FROM tbl_risk_events WHERE user_id = @user_id;
DELETE FROM tbl_idempotency_keys WHERE user_id = @user_id;
DELETE FROM tbl_otps WHERE user_id = @user_id;
DELETE FROM tbl_refresh_tokens WHERE user_id = @user_id;
DELETE FROM tbl_user_activity_logs WHERE user_id = @user_id;
DELETE FROM tbl_settlement_requests WHERE user_id = @user_id;
DELETE FROM tbl_referrals WHERE referrer_id = @user_id OR referred_id = @user_id;
DELETE FROM tbl_user_bank_accounts WHERE user_id = @user_id;
DELETE FROM tbl_bank_details WHERE user_id = @user_id;
DELETE FROM tbl_ekyc WHERE user_id = @user_id;
DELETE FROM tbl_pan_verifications WHERE user_id = @user_id;
DELETE FROM tbl_selfie_uploads WHERE user_id = @user_id;
DELETE FROM tbl_user_profiles WHERE user_id = @user_id;
DELETE FROM tbl_admin_activity_logs WHERE target_table = 'tbl_users' AND target_id = @user_id;

UPDATE tbl_cases SET user_id = NULL WHERE user_id = @user_id;

-- Delete all loan applications for this user
DELETE FROM tbl_loan_applications WHERE user_id = @user_id;

-- Delete user
DELETE FROM tbl_users WHERE id = @user_id;

-- -----------------------------------------------------------------------------
-- STEP 4: VERIFY (should return 0)
-- -----------------------------------------------------------------------------
SELECT COUNT(*) AS users_remaining FROM tbl_users WHERE id = @user_id OR customer_code = @customer_code;
SELECT COUNT(*) AS apps_remaining FROM tbl_loan_applications WHERE user_id = @user_id;

-- -----------------------------------------------------------------------------
-- STEP 5: COMMIT OR ROLLBACK
-- Change ROLLBACK to COMMIT when you are ready to permanently apply changes.
-- -----------------------------------------------------------------------------
-- COMMIT;
ROLLBACK;
