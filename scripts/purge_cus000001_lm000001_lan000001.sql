-- =============================================================================
-- PURGE customer + lead + loan account (production)
--   CUS000001  -> tbl_users.customer_code
--   LM000001   -> tbl_loan_applications.lead_id
--   LAN000001  -> tbl_loan_applications.loan_account_number
--
-- IMPORTANT
--   1. Take a DB backup before running (mysqldump / RDS snapshot).
--   2. Run the VERIFY section first. Confirm user_id + application_id match.
--   3. This deletes the ENTIRE customer (tbl_users row) and ALL their loans.
--      If this customer has more than one application, all will be removed.
--   4. S3 / Cloudinary files are NOT deleted by this script — see EXPORT DOCS.
--   5. Use START TRANSACTION … ROLLBACK first as a dry run, then COMMIT when sure.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- STEP 0 — VERIFY (run these alone first)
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
WHERE u.customer_code = 'CUS000001'
   OR la.lead_id = 'LM000001'
   OR la.loan_account_number = 'LAN000001';

-- Row counts per related table (replace @app_id / @user_id after verify)
-- SET @user_id = <from above>;
-- SET @app_id  = <from above>;

-- -----------------------------------------------------------------------------
-- STEP 1 — RESOLVE IDs (must match exactly one customer + one application)
-- -----------------------------------------------------------------------------
SET @customer_code = 'CUS000001';
SET @lead_id       = 'LM000001';
SET @lan           = 'LAN000001';

SELECT id INTO @user_id
FROM tbl_users
WHERE customer_code = @customer_code
LIMIT 1;

SELECT id INTO @app_id
FROM tbl_loan_applications
WHERE user_id = @user_id
  AND lead_id = @lead_id
  AND (loan_account_number = @lan OR @lan IS NULL OR @lan = '')
LIMIT 1;

-- Fallback if LAN not set yet on application
SELECT COALESCE(
  @app_id,
  (SELECT id FROM tbl_loan_applications WHERE user_id = @user_id AND lead_id = @lead_id LIMIT 1)
) INTO @app_id;

SELECT @user_id AS user_id, @app_id AS application_id;

-- Abort manually if either is NULL before continuing.

-- -----------------------------------------------------------------------------
-- STEP 2 — OPTIONAL: export document URLs before delete (S3 / Cloudinary cleanup)
-- -----------------------------------------------------------------------------
SELECT 'bank_statements' AS src, id, file_url AS url FROM tbl_bank_statements WHERE user_id = @user_id OR loan_application_id = @app_id
UNION ALL
SELECT 'salary_slips', id, file_url FROM tbl_salary_slips WHERE user_id = @user_id OR loan_application_id = @app_id
UNION ALL
SELECT 'residence_proofs', id, file_url FROM tbl_residence_proofs WHERE user_id = @user_id OR loan_application_id = @app_id
UNION ALL
SELECT 'selfie_uploads', id, selfie_url FROM tbl_selfie_uploads WHERE user_id = @user_id
UNION ALL
SELECT 'video_declarations', id, video_url FROM tbl_video_declarations WHERE loan_application_id = @app_id
UNION ALL
SELECT 'esign_documents', id, COALESCE(signed_document_url, document_url) FROM tbl_esign_documents WHERE loan_application_id = @app_id
UNION ALL
SELECT 'other_documents', id, document_url FROM tbl_application_other_documents WHERE loan_application_id = @app_id;

-- -----------------------------------------------------------------------------
-- STEP 3 — DELETE (wrap in transaction)
-- -----------------------------------------------------------------------------
START TRANSACTION;

-- --- Application-scoped tables without FK cascade to tbl_loan_applications ---
DELETE FROM tbl_collection_punches WHERE loan_application_id = @app_id;
DELETE FROM tbl_payment_transactions WHERE loan_application_id = @app_id OR user_id = @user_id;
DELETE FROM tbl_ledger_entries WHERE loan_application_id = @app_id OR user_id = @user_id;
DELETE FROM tbl_digitap_webhook_events WHERE loan_application_id = @app_id;
DELETE FROM tbl_bre_credit_runs WHERE loan_application_id = @app_id;
DELETE FROM tbl_bre_evaluations WHERE loan_application_id = @app_id;
DELETE FROM tbl_aa_consent_sessions WHERE loan_application_id = @app_id OR user_id = @user_id;
DELETE FROM tbl_loan_eligibility_audit_log WHERE application_id = @app_id;
DELETE FROM tbl_loan_eligibility_assessment WHERE application_id = @app_id;
DELETE FROM tbl_credit_ml_labels WHERE loan_application_id = @app_id;
DELETE FROM tbl_credit_allocation_history WHERE loan_application_id = @app_id;
DELETE FROM tbl_document_remarks WHERE loan_application_id = @app_id;
DELETE FROM tbl_application_other_documents WHERE loan_application_id = @app_id;
DELETE FROM tbl_uan_verifications WHERE application_id = @app_id OR user_id = @user_id;
DELETE FROM tbl_professional_verifications WHERE application_id = @app_id OR user_id = @user_id;
DELETE FROM tbl_verification_audit_logs WHERE application_id = @app_id OR user_id = @user_id;
DELETE FROM tbl_loan_status_history WHERE loan_application_id = @app_id;
DELETE FROM tbl_application_status_history WHERE application_id = @app_id;
DELETE FROM tbl_application_stage_events WHERE application_id = @app_id;
DELETE FROM tbl_application_review_rounds WHERE application_id = @app_id;
DELETE FROM tbl_application_cam_versions WHERE application_id = @app_id;
DELETE FROM tbl_application_cam WHERE application_id = @app_id;
DELETE FROM tbl_cibil_reports WHERE user_id = @user_id OR loan_application_id = @app_id;

-- --- Delete loan application (CASCADE: repayments, disbursements, esign, video, mandate, collections, part_payments, etc.) ---
DELETE FROM tbl_loan_applications WHERE id = @app_id;

-- --- User-scoped rows that may survive loan delete (SET NULL FKs or no FK) ---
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

-- Cases keep running but detach customer
UPDATE tbl_cases SET user_id = NULL WHERE user_id = @user_id;

-- Blacklist entry if created from this customer's PAN/mobile (optional — check first)
-- DELETE b FROM tbl_blacklisted_customers b
-- INNER JOIN tbl_user_profiles up ON up.pancard = b.pan_card OR up.mobile = b.mobile
-- WHERE up.user_id = @user_id;

-- --- Delete customer (CASCADE: profile, ekyc, pan, selfie, disbursal bank, etc.) ---
DELETE FROM tbl_users WHERE id = @user_id;

-- Review before commit:
-- SELECT COUNT(*) FROM tbl_users WHERE customer_code = 'CUS000001';
-- SELECT COUNT(*) FROM tbl_loan_applications WHERE lead_id = 'LM000001';

-- COMMIT;
-- ROLLBACK;
