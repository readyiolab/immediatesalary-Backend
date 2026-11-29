-- =============================================================================
-- OPS: Force-complete Financial Documents (bank_statement) for AA stuck case
--
-- Case
--   Customer : CUS000058
--   Lead     : LM000056
--
-- Why
--   Customer finished Digitap AA consent in browser, but onboarding UI stays on
--   "Waiting for consent…" until tbl_bank_statements has fetch_type=aa_fetch
--   AND analysis_status=completed. This script diagnoses that gap and can
--   force-complete the bank_statement journey step.
--
-- Ubuntu / RDS usage:
--   mysql -h <host> -P 3306 -u admin -p AarshFinconDB \
--     < scripts/force_complete_bank_statement_cus000058.sql
--
-- BEFORE RUNNING PART B
--   1. RDS snapshot / backup of affected tables
--   2. Run through PART A (diagnose) — confirm user_id / app_id and missing bank row
--   3. If salary slip is missing, upload via admin Documents or customer UI after PART B
--      (Complete Submission UI still requires salary slip even when step is completed)
--   4. Leave ROLLBACK at the bottom for a dry run; uncomment COMMIT only when after-SELECT looks correct
-- =============================================================================

SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;
SET collation_connection = 'utf8mb4_unicode_ci';

SET @customer_code = CONVERT('CUS000058' USING utf8mb4) COLLATE utf8mb4_unicode_ci;
SET @lead_id       = CONVERT('LM000056' USING utf8mb4) COLLATE utf8mb4_unicode_ci;

-- =============================================================================
-- PART A — DIAGNOSE (read-only)
-- =============================================================================
SET @user_id = NULL;
SET @app_id  = NULL;

SELECT id INTO @user_id
FROM tbl_users
WHERE customer_code COLLATE utf8mb4_unicode_ci = @customer_code
LIMIT 1;

SELECT la.id INTO @app_id
FROM tbl_loan_applications la
WHERE la.user_id = @user_id
  AND la.lead_id COLLATE utf8mb4_unicode_ci = @lead_id
ORDER BY la.id DESC
LIMIT 1;

SELECT
  @user_id AS resolved_user_id,
  @app_id AS resolved_application_id,
  @customer_code AS input_customer_code,
  @lead_id AS input_lead_id;

-- STOP if either is NULL — do not continue to PART B.

SELECT
  la.id,
  la.lead_id,
  la.loan_account_number,
  la.application_status,
  la.customer_status,
  la.internal_status,
  u.customer_code
FROM tbl_loan_applications la
JOIN tbl_users u ON u.id = la.user_id
WHERE la.id = @app_id;

SELECT
  id,
  status,
  provider,
  provider_request_id,
  provider_txn_id,
  provider_status,
  provider_code,
  (raw_report_json IS NOT NULL AND LENGTH(raw_report_json) > 2) AS has_raw_report,
  granted_at,
  webhook_received_at,
  report_fetched_at,
  initiated_at
FROM tbl_aa_consent_sessions
WHERE loan_application_id = @app_id
ORDER BY id DESC
LIMIT 10;

SELECT
  id,
  fetch_type,
  analysis_status,
  bank_name,
  LEFT(COALESCE(statement_url, ''), 80) AS statement_url_prefix,
  aa_consent_id,
  created_at,
  updated_at
FROM tbl_bank_statements
WHERE loan_application_id = @app_id
   OR user_id = @user_id
ORDER BY id DESC
LIMIT 20;

SELECT
  id,
  LEFT(COALESCE(file_url, ''), 80) AS file_url_prefix,
  month_tag,
  created_at
FROM tbl_salary_slips
WHERE loan_application_id = @app_id
   OR user_id = @user_id
ORDER BY id DESC
LIMIT 10;

SELECT
  id,
  step_name,
  step_order,
  step_status,
  completed_at,
  updated_at
FROM tbl_application_steps
WHERE user_id = @user_id
  AND loan_application_id = @app_id
  AND step_name = 'bank_statement';

-- If salary slip SELECT is empty: after PART B, upload salary via admin or customer UI.

-- =============================================================================
-- PART B — FORCE-COMPLETE (transaction)
-- =============================================================================
START TRANSACTION;

-- B1: Ensure AA-style bank row exists and is marked completed
SET @existing_aa_bank_id = NULL;
SELECT id INTO @existing_aa_bank_id
FROM tbl_bank_statements
WHERE user_id = @user_id
  AND loan_application_id = @app_id
  AND fetch_type = 'aa_fetch'
ORDER BY id DESC
LIMIT 1;

UPDATE tbl_bank_statements
SET
  fetch_type = 'aa_fetch',
  analysis_status = 'completed',
  bank_name = COALESCE(NULLIF(bank_name, ''), 'Ops Manual AA'),
  analysis_report = COALESCE(
    NULLIF(analysis_report, ''),
    JSON_OBJECT(
      'ops_force', true,
      'provider', 'manual',
      'customer_code', 'CUS000058',
      'lead_id', 'LM000056',
      'forced_at', DATE_FORMAT(NOW(), '%Y-%m-%d %H:%i:%s')
    )
  ),
  updated_at = NOW()
WHERE id = @existing_aa_bank_id;

INSERT INTO tbl_bank_statements (
  user_id,
  loan_application_id,
  fetch_type,
  analysis_status,
  bank_name,
  analysis_report,
  created_at,
  updated_at
)
SELECT
  @user_id,
  @app_id,
  'aa_fetch',
  'completed',
  'Ops Manual AA',
  JSON_OBJECT(
    'ops_force', true,
    'provider', 'manual',
    'customer_code', 'CUS000058',
    'lead_id', 'LM000056',
    'forced_at', DATE_FORMAT(NOW(), '%Y-%m-%d %H:%i:%s')
  ),
  NOW(),
  NOW()
FROM DUAL
WHERE @existing_aa_bank_id IS NULL
  AND @user_id IS NOT NULL
  AND @app_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1
    FROM tbl_bank_statements
    WHERE user_id = @user_id
      AND loan_application_id = @app_id
      AND fetch_type = 'aa_fetch'
      AND analysis_status = 'completed'
  );

-- B2: Unstick latest AA session if still pending / in_progress / granted
UPDATE tbl_aa_consent_sessions
SET
  status = 'report_ready',
  granted_at = COALESCE(granted_at, NOW())
WHERE id = (
  SELECT id FROM (
    SELECT id
    FROM tbl_aa_consent_sessions
    WHERE loan_application_id = @app_id
    ORDER BY id DESC
    LIMIT 1
  ) latest
)
AND status IN ('pending', 'in_progress', 'granted');

-- B3: Complete bank_statement journey step
INSERT INTO tbl_application_steps (
  user_id,
  loan_application_id,
  step_name,
  step_order,
  step_status,
  completed_at,
  created_at,
  updated_at
) VALUES (
  @user_id,
  @app_id,
  'bank_statement',
  6,
  'completed',
  NOW(),
  NOW(),
  NOW()
)
ON DUPLICATE KEY UPDATE
  step_status = 'completed',
  completed_at = COALESCE(completed_at, NOW()),
  updated_at = NOW();

-- =============================================================================
-- AFTER — VERIFY (then COMMIT or ROLLBACK)
-- =============================================================================
SELECT
  id,
  fetch_type,
  analysis_status,
  bank_name,
  LEFT(COALESCE(analysis_report, ''), 120) AS analysis_report_prefix,
  updated_at
FROM tbl_bank_statements
WHERE loan_application_id = @app_id
ORDER BY id DESC
LIMIT 5;

SELECT
  id,
  status,
  granted_at,
  (raw_report_json IS NOT NULL AND LENGTH(raw_report_json) > 2) AS has_raw_report
FROM tbl_aa_consent_sessions
WHERE loan_application_id = @app_id
ORDER BY id DESC
LIMIT 3;

SELECT
  id,
  step_name,
  step_status,
  completed_at
FROM tbl_application_steps
WHERE user_id = @user_id
  AND loan_application_id = @app_id
  AND step_name = 'bank_statement';

SELECT
  COUNT(*) AS salary_slip_count
FROM tbl_salary_slips
WHERE loan_application_id = @app_id OR user_id = @user_id;
-- If salary_slip_count = 0: upload salary slip before customer can leave Financial Documents UI.

-- Dry run (default):
ROLLBACK;
-- When after-SELECT looks correct, comment ROLLBACK above and uncomment:
-- COMMIT;
