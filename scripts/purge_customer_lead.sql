-- =============================================================================
-- REUSABLE PURGE: customer + lead + LAN (production)
--
-- Ubuntu usage (edit the 3 values below, then run):
--   mysql -h HOST -P 3306 -u admin -p DB_NAME < scripts/purge_customer_lead.sql
--
-- Or use the wrapper:
--   ./scripts/purge-customer.sh CUS000002 LM000002 LAN000002
--
-- WHAT IT DOES
--   - Deletes ONE loan application (by lead_id / LAN)
--   - Deletes the ENTIRE customer (tbl_users) and ALL their other loans too
--
-- BEFORE RUNNING
--   1. RDS snapshot / mysqldump backup
--   2. Change @customer_code, @lead_id, @lan below
--   3. Run verify block — confirm user_id + application_id
--   4. Uncomment COMMIT at bottom when sure (default: ROLLBACK for safety)
--
-- S3 / Cloudinary files are NOT removed — run EXPORT DOCS section if needed.
-- =============================================================================

-- ┌─────────────────────────────────────────────────────────────────────────┐
-- │ CHANGE ONLY THESE 3 LINES FOR EACH PURGE                                │
-- └─────────────────────────────────────────────────────────────────────────┘
SET @customer_code = 'CUS000000';   -- e.g. CUS000002
SET @lead_id       = 'LM000000';    -- e.g. LM000002  (use NULL if unknown)
SET @lan           = 'LAN000000';   -- e.g. LAN000002 (use NULL if not issued)

-- =============================================================================
-- STEP 1 — RESOLVE user_id + application_id
-- =============================================================================
SET @user_id = NULL;
SET @app_id  = NULL;

-- Find user from customer code
SELECT id INTO @user_id
FROM tbl_users
WHERE customer_code = @customer_code
LIMIT 1;

-- Fallback: find user from lead / LAN
SELECT COALESCE(@user_id, la.user_id) INTO @user_id
FROM tbl_loan_applications la
WHERE (@lead_id IS NOT NULL AND la.lead_id = @lead_id)
   OR (@lan IS NOT NULL AND @lan <> '' AND la.loan_account_number = @lan)
LIMIT 1;

-- Find application (prefer lead_id + LAN match)
SELECT la.id INTO @app_id
FROM tbl_loan_applications la
WHERE la.user_id = @user_id
  AND (@lead_id IS NULL OR @lead_id = '' OR la.lead_id = @lead_id)
  AND (
    @lan IS NULL OR @lan = ''
    OR la.loan_account_number = @lan
    OR la.loan_account_number IS NULL
    OR la.loan_account_number = ''
  )
ORDER BY
  (la.lead_id = @lead_id) DESC,
  (la.loan_account_number = @lan) DESC,
  la.id DESC
LIMIT 1;

-- Fallback: latest application for this user
SELECT COALESCE(
  @app_id,
  (SELECT id FROM tbl_loan_applications WHERE user_id = @user_id ORDER BY id DESC LIMIT 1)
) INTO @app_id;

SELECT
  @user_id AS resolved_user_id,
  @app_id AS resolved_application_id,
  @customer_code AS input_customer_code,
  @lead_id AS input_lead_id,
  @lan AS input_lan;

-- STOP HERE if user_id or app_id is NULL — fix the codes above.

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
WHERE u.id = @user_id
   OR la.id = @app_id;

-- Other applications for same customer (will also be removed when user is deleted)
SELECT id, lead_id, loan_account_number, application_status, created_at
FROM tbl_loan_applications
WHERE user_id = @user_id AND id <> @app_id;

-- =============================================================================
-- STEP 2 — OPTIONAL: export file URLs (S3 / Cloudinary manual cleanup)
-- =============================================================================
SELECT 'bank_statements' AS src, id, file_url AS url
FROM tbl_bank_statements WHERE user_id = @user_id OR loan_application_id = @app_id
UNION ALL
SELECT 'salary_slips', id, file_url
FROM tbl_salary_slips WHERE user_id = @user_id OR loan_application_id = @app_id
UNION ALL
SELECT 'residence_proofs', id, file_url
FROM tbl_residence_proofs WHERE user_id = @user_id OR loan_application_id = @app_id
UNION ALL
SELECT 'selfie_uploads', id, selfie_url
FROM tbl_selfie_uploads WHERE user_id = @user_id
UNION ALL
SELECT 'video_declarations', id, video_url
FROM tbl_video_declarations WHERE loan_application_id = @app_id
UNION ALL
SELECT 'esign_documents', id, COALESCE(signed_document_url, document_url)
FROM tbl_esign_documents WHERE loan_application_id = @app_id
UNION ALL
SELECT 'other_documents', id, document_url
FROM tbl_application_other_documents WHERE loan_application_id = @app_id;

-- =============================================================================
-- STEP 3 — DELETE (transaction)
-- =============================================================================
START TRANSACTION;

-- Application-scoped (no FK cascade to tbl_loan_applications)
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

-- Delete target loan (CASCADE: repayments, disbursements, esign, video, mandate, collections…)
DELETE FROM tbl_loan_applications WHERE id = @app_id;

-- Delete any other loans for same customer
DELETE FROM tbl_loan_applications WHERE user_id = @user_id AND id <> @app_id;

-- User-scoped leftovers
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

UPDATE tbl_cases SET user_id = NULL WHERE user_id = @user_id;

-- Delete customer (CASCADE: profile, ekyc, pan, selfie, disbursal bank…)
DELETE FROM tbl_users WHERE id = @user_id;

-- =============================================================================
-- STEP 4 — VERIFY (must be 0 before COMMIT)
-- =============================================================================
SELECT COUNT(*) AS users_left
FROM tbl_users
WHERE id = @user_id OR customer_code = @customer_code;

SELECT COUNT(*) AS leads_left
FROM tbl_loan_applications
WHERE id = @app_id OR lead_id = @lead_id;

SELECT COUNT(*) AS lan_left
FROM tbl_loan_applications
WHERE loan_account_number = @lan AND @lan IS NOT NULL AND @lan <> '';

-- ┌─────────────────────────────────────────────────────────────────────────┐
-- │ UNCOMMENT ONE LINE ONLY                                                   │
-- └─────────────────────────────────────────────────────────────────────────┘
ROLLBACK;
-- COMMIT;
