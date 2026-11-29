-- =============================================================================
-- PURGE TEST CASES (CUS000001 / LM000001 / LAN000001 & CUS000002 / LM000002 / LAN000002)
-- Safely deletes both test customers and all associated application, verification,
-- financial, and audit data within a single ACID transaction.
--
-- TARGET CUSTOMERS:
--   1. CUS000001 / LM000001 / LAN000001
--   2. CUS000002 / LM000002 / LAN000002 (Gorakhpur, UP - 8299109467 / a****@gmail.com)
--
-- HOW TO RUN:
--   1. Run STEP 0 first to verify the records that will be deleted.
--   2. Run STEP 1 to STEP 4 in a transaction (starts with START TRANSACTION).
--   3. Review the verification check before running COMMIT.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- STEP 0 — PRE-CHECK / VERIFY (Run this SELECT alone to inspect rows)
-- -----------------------------------------------------------------------------
SELECT 
  u.id AS user_id,
  u.customer_code,
  u.mobile,
  u.email,
  up.full_name,
  la.id AS application_id,
  la.lead_id,
  la.loan_account_number,
  la.application_status,
  la.created_at
FROM tbl_users u
LEFT JOIN tbl_user_profiles up ON up.user_id = u.id
LEFT JOIN tbl_loan_applications la ON la.user_id = u.id
WHERE u.customer_code IN ('CUS000001', 'CUS000002')
   OR la.lead_id IN ('LM000001', 'LM000002')
   OR la.loan_account_number IN ('LAN000001', 'LAN000002', 'IR000001', 'IR000002');

-- -----------------------------------------------------------------------------
-- STEP 1 — RESOLVE TARGET IDS INTO TEMPORARY TABLES
-- -----------------------------------------------------------------------------
START TRANSACTION;

DROP TEMPORARY TABLE IF EXISTS tmp_purge_users;
CREATE TEMPORARY TABLE tmp_purge_users AS
SELECT DISTINCT id AS user_id
FROM tbl_users
WHERE customer_code IN ('CUS000001', 'CUS000002')
   OR mobile IN ('8299109467')
   OR id IN (
     SELECT user_id FROM tbl_loan_applications
     WHERE lead_id IN ('LM000001', 'LM000002')
        OR loan_account_number IN ('LAN000001', 'LAN000002', 'IR000001', 'IR000002')
   );

DROP TEMPORARY TABLE IF EXISTS tmp_purge_apps;
CREATE TEMPORARY TABLE tmp_purge_apps AS
SELECT DISTINCT id AS application_id
FROM tbl_loan_applications
WHERE user_id IN (SELECT user_id FROM tmp_purge_users)
   OR lead_id IN ('LM000001', 'LM000002')
   OR loan_account_number IN ('LAN000001', 'LAN000002', 'IR000001', 'IR000002');

-- Show matched IDs
SELECT 'Matched Users' AS info, user_id FROM tmp_purge_users;
SELECT 'Matched Applications' AS info, application_id FROM tmp_purge_apps;

-- -----------------------------------------------------------------------------
-- STEP 2 — DELETE APPLICATION-SCOPED CHILD RECORDS
-- -----------------------------------------------------------------------------
DELETE FROM tbl_collection_punches WHERE loan_application_id IN (SELECT application_id FROM tmp_purge_apps);
DELETE FROM tbl_payment_transactions WHERE loan_application_id IN (SELECT application_id FROM tmp_purge_apps) OR user_id IN (SELECT user_id FROM tmp_purge_users);
DELETE FROM tbl_ledger_entries WHERE loan_application_id IN (SELECT application_id FROM tmp_purge_apps) OR user_id IN (SELECT user_id FROM tmp_purge_users);
DELETE FROM tbl_disbursements WHERE loan_application_id IN (SELECT application_id FROM tmp_purge_apps);
DELETE FROM tbl_repayments WHERE loan_application_id IN (SELECT application_id FROM tmp_purge_apps);
DELETE FROM tbl_mandate_registrations WHERE loan_application_id IN (SELECT application_id FROM tmp_purge_apps) OR user_id IN (SELECT user_id FROM tmp_purge_users);
DELETE FROM tbl_esign_documents WHERE loan_application_id IN (SELECT application_id FROM tmp_purge_apps);
DELETE FROM tbl_video_declarations WHERE loan_application_id IN (SELECT application_id FROM tmp_purge_apps);
DELETE FROM tbl_digitap_webhook_events WHERE loan_application_id IN (SELECT application_id FROM tmp_purge_apps);
DELETE FROM tbl_bre_credit_runs WHERE loan_application_id IN (SELECT application_id FROM tmp_purge_apps);
DELETE FROM tbl_bre_evaluations WHERE loan_application_id IN (SELECT application_id FROM tmp_purge_apps);
DELETE FROM tbl_aa_consent_sessions WHERE loan_application_id IN (SELECT application_id FROM tmp_purge_apps) OR user_id IN (SELECT user_id FROM tmp_purge_users);
DELETE FROM tbl_loan_eligibility_audit_log WHERE application_id IN (SELECT application_id FROM tmp_purge_apps);
DELETE FROM tbl_loan_eligibility_assessment WHERE application_id IN (SELECT application_id FROM tmp_purge_apps);
DELETE FROM tbl_credit_ml_labels WHERE loan_application_id IN (SELECT application_id FROM tmp_purge_apps);
DELETE FROM tbl_credit_allocation_history WHERE loan_application_id IN (SELECT application_id FROM tmp_purge_apps);
DELETE FROM tbl_document_remarks WHERE loan_application_id IN (SELECT application_id FROM tmp_purge_apps);
DELETE FROM tbl_application_other_documents WHERE loan_application_id IN (SELECT application_id FROM tmp_purge_apps);
DELETE FROM tbl_uan_verifications WHERE application_id IN (SELECT application_id FROM tmp_purge_apps) OR user_id IN (SELECT user_id FROM tmp_purge_users);
DELETE FROM tbl_professional_verifications WHERE application_id IN (SELECT application_id FROM tmp_purge_apps) OR user_id IN (SELECT user_id FROM tmp_purge_users);
DELETE FROM tbl_verification_audit_logs WHERE application_id IN (SELECT application_id FROM tmp_purge_apps) OR user_id IN (SELECT user_id FROM tmp_purge_users);
DELETE FROM tbl_loan_status_history WHERE loan_application_id IN (SELECT application_id FROM tmp_purge_apps);
DELETE FROM tbl_application_status_history WHERE application_id IN (SELECT application_id FROM tmp_purge_apps);
DELETE FROM tbl_application_stage_events WHERE application_id IN (SELECT application_id FROM tmp_purge_apps);
DELETE FROM tbl_application_review_rounds WHERE application_id IN (SELECT application_id FROM tmp_purge_apps);
DELETE FROM tbl_application_cam_versions WHERE application_id IN (SELECT application_id FROM tmp_purge_apps);
DELETE FROM tbl_application_cam WHERE application_id IN (SELECT application_id FROM tmp_purge_apps);
DELETE FROM tbl_admin_activity_logs WHERE target_table = 'tbl_loan_applications' AND target_id IN (SELECT application_id FROM tmp_purge_apps);

-- -----------------------------------------------------------------------------
-- STEP 3 — DELETE USER-SCOPED RECORDS
-- -----------------------------------------------------------------------------
DELETE FROM tbl_cibil_reports WHERE user_id IN (SELECT user_id FROM tmp_purge_users);
DELETE FROM tbl_bank_statements WHERE user_id IN (SELECT user_id FROM tmp_purge_users);
DELETE FROM tbl_salary_slips WHERE user_id IN (SELECT user_id FROM tmp_purge_users);
DELETE FROM tbl_residence_proofs WHERE user_id IN (SELECT user_id FROM tmp_purge_users);
DELETE FROM tbl_reference_details WHERE user_id IN (SELECT user_id FROM tmp_purge_users);
DELETE FROM tbl_application_steps WHERE user_id IN (SELECT user_id FROM tmp_purge_users);
DELETE FROM tbl_call_logs WHERE user_id IN (SELECT user_id FROM tmp_purge_users);
DELETE FROM tbl_event_stream WHERE user_id IN (SELECT user_id FROM tmp_purge_users);
DELETE FROM tbl_risk_events WHERE user_id IN (SELECT user_id FROM tmp_purge_users);
DELETE FROM tbl_idempotency_keys WHERE user_id IN (SELECT user_id FROM tmp_purge_users);
DELETE FROM tbl_otps WHERE user_id IN (SELECT user_id FROM tmp_purge_users);
DELETE FROM tbl_refresh_tokens WHERE user_id IN (SELECT user_id FROM tmp_purge_users);
DELETE FROM tbl_user_activity_logs WHERE user_id IN (SELECT user_id FROM tmp_purge_users);
DELETE FROM tbl_settlement_requests WHERE user_id IN (SELECT user_id FROM tmp_purge_users);
DELETE FROM tbl_referrals WHERE referrer_id IN (SELECT user_id FROM tmp_purge_users) OR referred_id IN (SELECT user_id FROM tmp_purge_users);
DELETE FROM tbl_disbursal_bank_details WHERE user_id IN (SELECT user_id FROM tmp_purge_users);
DELETE FROM tbl_ekyc_verifications WHERE user_id IN (SELECT user_id FROM tmp_purge_users);
DELETE FROM tbl_pan_verifications WHERE user_id IN (SELECT user_id FROM tmp_purge_users);
DELETE FROM tbl_selfie_uploads WHERE user_id IN (SELECT user_id FROM tmp_purge_users);
DELETE FROM tbl_user_profiles WHERE user_id IN (SELECT user_id FROM tmp_purge_users);
DELETE FROM tbl_admin_activity_logs WHERE target_table = 'tbl_users' AND target_id IN (SELECT user_id FROM tmp_purge_users);

-- Unlink any active collection cases
UPDATE tbl_cases SET user_id = NULL WHERE user_id IN (SELECT user_id FROM tmp_purge_users);

-- -----------------------------------------------------------------------------
-- STEP 4 — DELETE PARENT LOAN APPLICATIONS & USERS
-- -----------------------------------------------------------------------------
DELETE FROM tbl_loan_applications WHERE id IN (SELECT application_id FROM tmp_purge_apps);
DELETE FROM tbl_users WHERE id IN (SELECT user_id FROM tmp_purge_users);

-- Clean up temp tables
DROP TEMPORARY TABLE IF EXISTS tmp_purge_apps;
DROP TEMPORARY TABLE IF EXISTS tmp_purge_users;

-- -----------------------------------------------------------------------------
-- STEP 5 — VERIFICATION & COMMIT
-- -----------------------------------------------------------------------------
SELECT 
  (SELECT COUNT(*) FROM tbl_users WHERE customer_code IN ('CUS000001', 'CUS000002')) AS remaining_users,
  (SELECT COUNT(*) FROM tbl_loan_applications WHERE lead_id IN ('LM000001', 'LM000002')) AS remaining_applications;

-- Review output above (should be 0 and 0).
COMMIT;
