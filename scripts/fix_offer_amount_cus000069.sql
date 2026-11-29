-- =============================================================================
-- PRODUCTION FIX: offer amount 50000 → 30000 (offer_sent only)
--
-- Case
--   Customer : CUS000069
--   Lead     : LM000066
--   LAN      : LAN000015
--   Status   : offer_sent  (must still be offer_sent — script aborts otherwise)
--   Change   : recommended / approved / offer amount 50000 → 30000
--              Recalculates interest, fees, GST, disbursement, repayment
--              Updates CAM particulars + latest CAM version snapshot
--
-- Ubuntu / RDS usage (use your real RDS endpoint — not the word HOST):
--   mysql -h database-1.xxxxx.ap-south-1.rds.amazonaws.com -P 3306 -u admin -p AarshFinconDB \
--     < scripts/fix_offer_amount_cus000069.sql
--
-- BEFORE RUNNING
--   1. RDS snapshot / mysqldump backup of the affected tables
--   2. Confirm the three IDs below are correct
--   3. Run through STEP 2 VERIFY — confirm user_id, app_id, status=offer_sent, amounts=50000
--   4. Leave ROLLBACK at the bottom for a dry run; uncomment COMMIT only when after-SELECT looks correct
--
-- EXPECTED AFTER (fee math matches productService.calculateLoanDetails)
--   approved_amount / recommended_loan_amount = 30000
--   With process_fee 10% + GST 18%:
--     total_fees        = 3000
--     gst_on_fees       = 540
--     total_deductions  = 3540
--     disbursement_amount = 26460
--   interest / total_repayment depend on tenure_days × applied_interest_rate_daily
--
-- OUT OF SCOPE
--   principal_amount / requested_amount (customer applied)
--   tbl_disbursements / tbl_repayments (not created at offer_sent)
--   Already-sent offer email/SMS (cannot retract via SQL)
-- =============================================================================

-- Avoid utf8mb4_0900_ai_ci (connection) vs utf8mb4_unicode_ci (table) mix
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;
SET collation_connection = 'utf8mb4_unicode_ci';

-- ┌─────────────────────────────────────────────────────────────────────────┐
-- │ TARGET CASE (edit only if reusing for another offer_sent correction)    │
-- └─────────────────────────────────────────────────────────────────────────┘
SET @customer_code = CONVERT('CUS000069' USING utf8mb4) COLLATE utf8mb4_unicode_ci;
SET @lead_id       = CONVERT('LM000066' USING utf8mb4) COLLATE utf8mb4_unicode_ci;
SET @lan           = CONVERT('LAN000015' USING utf8mb4) COLLATE utf8mb4_unicode_ci;

SET @old_amount    = 50000.00;
SET @new_amount    = 30000.00;
SET @gst_rate      = 0.18;

-- =============================================================================
-- STEP 1 — RESOLVE user_id + application_id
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
  AND la.loan_account_number COLLATE utf8mb4_unicode_ci = @lan
ORDER BY la.id DESC
LIMIT 1;

SELECT
  @user_id AS resolved_user_id,
  @app_id AS resolved_application_id,
  @customer_code AS input_customer_code,
  @lead_id AS input_lead_id,
  @lan AS input_lan;

-- STOP if either is NULL — do not continue.

-- =============================================================================
-- STEP 2 — VERIFY BEFORE (sign-off)
-- =============================================================================
SELECT
  u.id AS user_id,
  u.customer_code,
  la.id AS application_id,
  la.lead_id,
  la.loan_account_number,
  la.application_status,
  la.principal_amount,
  la.requested_amount,
  la.recommended_loan_amount,
  la.approved_amount,
  la.tenure_days,
  la.applied_interest_rate_daily,
  la.processing_fee_percent,
  la.processing_fee_amount,
  la.interest_amount,
  la.total_deductions,
  la.disbursement_amount,
  la.total_repayment_amount,
  la.total_payable,
  la.fee_breakdown,
  la.offer_sent_at
FROM tbl_users u
JOIN tbl_loan_applications la ON la.user_id = u.id
WHERE la.id = @app_id;

SELECT
  cam.id AS cam_id,
  cam.latest_version_no,
  cam.particulars_json,
  JSON_UNQUOTE(JSON_EXTRACT(cam.particulars_json, '$.loan_recommended')) AS cam_loan_recommended,
  JSON_UNQUOTE(JSON_EXTRACT(cam.particulars_json, '$.admin_fee_pct')) AS cam_admin_fee_pct,
  JSON_UNQUOTE(JSON_EXTRACT(cam.particulars_json, '$.gst_pct')) AS cam_gst_pct,
  JSON_UNQUOTE(JSON_EXTRACT(cam.particulars_json, '$.roi_pct')) AS cam_roi_pct,
  JSON_UNQUOTE(JSON_EXTRACT(cam.particulars_json, '$.tenure_days')) AS cam_tenure_days,
  JSON_UNQUOTE(JSON_EXTRACT(cam.particulars_json, '$.net_disb_amount')) AS cam_net_disb
FROM tbl_application_cam cam
WHERE cam.application_id = @app_id;

SELECT
  v.id AS version_id,
  v.version_no,
  JSON_UNQUOTE(JSON_EXTRACT(v.snapshot_json, '$.particulars.loan_recommended')) AS snap_loan_recommended
FROM tbl_application_cam_versions v
WHERE v.application_id = @app_id
ORDER BY v.version_no DESC
LIMIT 3;

SELECT id, approved_amount, final_verdict, created_at
FROM tbl_bre_credit_runs
WHERE loan_application_id = @app_id
ORDER BY id DESC
LIMIT 5;

SELECT
  id,
  proposed_loan_amount,
  income_eligible_amount,
  bureau_eligible_amount,
  final_eligible_amount
FROM tbl_loan_eligibility_assessment
WHERE application_id = @app_id;

-- =============================================================================
-- STEP 3 — GUARDS + LOAD INPUTS FOR RECALC
-- =============================================================================
SET @status = NULL;
SET @approved = NULL;
SET @recommended = NULL;
SET @tenure = NULL;
SET @rate_daily = NULL;
SET @fee_pct_col = NULL;
SET @fee_breakdown_raw = NULL;

SELECT
  application_status,
  approved_amount,
  recommended_loan_amount,
  tenure_days,
  applied_interest_rate_daily,
  processing_fee_percent,
  fee_breakdown
INTO
  @status,
  @approved,
  @recommended,
  @tenure,
  @rate_daily,
  @fee_pct_col,
  @fee_breakdown_raw
FROM tbl_loan_applications
WHERE id = @app_id
LIMIT 1;

-- Abort flags (1 = OK to proceed)
SET @ok_status = IF(
  LOWER(TRIM(CONVERT(COALESCE(@status, '') USING utf8mb4) COLLATE utf8mb4_unicode_ci))
    = CONVERT('offer_sent' USING utf8mb4) COLLATE utf8mb4_unicode_ci,
  1,
  0
);
SET @ok_approved = IF(ROUND(COALESCE(@approved, 0), 2) = ROUND(@old_amount, 2), 1, 0);
SET @ok_ids = IF(@user_id IS NOT NULL AND @app_id IS NOT NULL, 1, 0);

SELECT
  @ok_ids AS ok_ids,
  @ok_status AS ok_status_offer_sent,
  @ok_approved AS ok_approved_is_50000,
  @status AS current_status,
  @approved AS current_approved_amount,
  @recommended AS current_recommended_amount,
  CASE
    WHEN @ok_ids = 0 THEN 'ABORT: could not resolve user/app'
    WHEN @ok_status = 0 THEN 'ABORT: application_status is not offer_sent'
    WHEN @ok_approved = 0 THEN 'ABORT: approved_amount is not 50000'
    ELSE 'OK: proceed with transaction'
  END AS guard_message;

-- Fee % from fee_breakdown JSON (prefer process_fee), else column
SET @fb = CAST(NULLIF(@fee_breakdown_raw, '') AS JSON);
SET @fee_pct = COALESCE(
  NULLIF(CAST(JSON_UNQUOTE(JSON_EXTRACT(@fb, '$.process_fee')) AS DECIMAL(10,4)), 0),
  NULLIF(CAST(JSON_UNQUOTE(JSON_EXTRACT(@fb, '$.processing_fee')) AS DECIMAL(10,4)), 0),
  NULLIF(CAST(JSON_UNQUOTE(JSON_EXTRACT(@fb, '$.platform_fee')) AS DECIMAL(10,4)), 0),
  NULLIF(CAST(@fee_pct_col AS DECIMAL(10,4)), 0),
  10.0000
);

SET @tenure = COALESCE(@tenure, 0);
SET @rate_daily = COALESCE(@rate_daily, 0);

-- Offer recalculation (same formulas as productService.calculateLoanDetails)
SET @interest = ROUND((@new_amount * @rate_daily * @tenure) / 100, 3);
SET @total_fees = ROUND((@new_amount * @fee_pct) / 100, 3);
SET @gst_on_fees = ROUND(@total_fees * @gst_rate, 3);
SET @total_deductions = ROUND(@total_fees + @gst_on_fees, 3);
SET @disbursement = ROUND(@new_amount - @total_deductions, 3);
SET @total_repayment = ROUND(@new_amount + @interest, 3);

SELECT
  @new_amount AS new_principal,
  @fee_pct AS fee_percent_used,
  @tenure AS tenure_days,
  @rate_daily AS rate_daily,
  @interest AS new_interest_amount,
  @total_fees AS new_total_fees,
  @gst_on_fees AS new_gst_on_fees,
  @total_deductions AS new_total_deductions,
  @disbursement AS new_disbursement_amount,
  @total_repayment AS new_total_repayment;

-- CAM inputs
SET @cam_json = NULL;
SELECT particulars_json INTO @cam_json
FROM tbl_application_cam
WHERE application_id = @app_id
LIMIT 1;

SET @cam = CAST(@cam_json AS JSON);
SET @admin_fee_pct = COALESCE(
  CAST(JSON_UNQUOTE(JSON_EXTRACT(@cam, '$.admin_fee_pct')) AS DECIMAL(10,4)),
  @fee_pct
);
SET @cam_gst_pct = COALESCE(
  CAST(JSON_UNQUOTE(JSON_EXTRACT(@cam, '$.gst_pct')) AS DECIMAL(10,4)),
  18.0000
);
SET @roi_pct = CAST(JSON_UNQUOTE(JSON_EXTRACT(@cam, '$.roi_pct')) AS DECIMAL(10,6));
SET @cam_tenure = COALESCE(
  CAST(JSON_UNQUOTE(JSON_EXTRACT(@cam, '$.tenure_days')) AS DECIMAL(10,2)),
  @tenure
);
SET @roi_freq = LOWER(COALESCE(
  CONVERT(JSON_UNQUOTE(JSON_EXTRACT(@cam, '$.roi_frequency')) USING utf8mb4) COLLATE utf8mb4_unicode_ci,
  CONVERT('daily' USING utf8mb4) COLLATE utf8mb4_unicode_ci
));
SET @foir_income = CAST(JSON_UNQUOTE(JSON_EXTRACT(@cam, '$.foir_income')) AS DECIMAL(14,2));
-- Fallback FOIR income from old final_foir if present: income = recommended / (foir/100)
SET @old_final_foir = CAST(JSON_UNQUOTE(JSON_EXTRACT(@cam, '$.final_foir_pct')) AS DECIMAL(14,4));
SET @foir_income = COALESCE(
  NULLIF(@foir_income, 0),
  IF(@old_final_foir IS NOT NULL AND @old_final_foir > 0,
     ROUND(@old_amount / (@old_final_foir / 100), 2),
     NULL)
);

SET @cam_admin_fee = ROUND(@new_amount * (@admin_fee_pct / 100), 2);
SET @cam_gst_amt = ROUND(@cam_admin_fee * (@cam_gst_pct / 100), 2);
SET @cam_total_admin = ROUND(@cam_admin_fee + @cam_gst_amt, 2);
SET @cam_net_disb = ROUND(@new_amount - @cam_total_admin, 2);

SET @cam_interest = 0;
SET @cam_interest = CASE
  WHEN @roi_pct IS NULL OR @cam_tenure IS NULL THEN 0
  WHEN @roi_freq = CONVERT('annual' USING utf8mb4) COLLATE utf8mb4_unicode_ci
    THEN ROUND(@new_amount * (@roi_pct / 100) * (@cam_tenure / 365), 2)
  WHEN @roi_freq = CONVERT('monthly' USING utf8mb4) COLLATE utf8mb4_unicode_ci
    THEN ROUND(@new_amount * (@roi_pct / 100) * (@cam_tenure / 30), 2)
  ELSE ROUND(@new_amount * (@roi_pct / 100) * @cam_tenure, 2)
END;
SET @cam_repay = ROUND(@new_amount + @cam_interest, 2);
SET @cam_final_foir = IF(
  @foir_income IS NOT NULL AND @foir_income > 0,
  ROUND((@new_amount / @foir_income) * 100, 2),
  NULL
);

SELECT
  @admin_fee_pct AS cam_admin_fee_pct,
  @cam_gst_pct AS cam_gst_pct,
  @roi_pct AS cam_roi_pct,
  @roi_freq AS cam_roi_frequency,
  @cam_tenure AS cam_tenure_days,
  @cam_admin_fee AS new_cam_admin_fee_amount,
  @cam_gst_amt AS new_cam_gst_amount,
  @cam_total_admin AS new_cam_total_admin_fee,
  @cam_net_disb AS new_cam_net_disb_amount,
  @cam_interest AS new_cam_interest_amount,
  @cam_repay AS new_cam_repay_amount,
  @cam_final_foir AS new_cam_final_foir_pct;

-- =============================================================================
-- STEP 4 — TRANSACTION (default ROLLBACK)
-- Only runs updates when guards pass.
-- =============================================================================
START TRANSACTION;

-- Dummy no-op so transaction is valid even if we skip updates
SELECT 1;

-- Application offer fields
UPDATE tbl_loan_applications
SET
  recommended_loan_amount = @new_amount,
  approved_amount         = @new_amount,
  interest_amount         = @interest,
  processing_fee_amount   = @total_fees,
  processing_fee_percent  = @fee_pct,
  total_deductions        = @total_deductions,
  disbursement_amount     = @disbursement,
  total_repayment_amount  = @total_repayment,
  total_payable           = @total_repayment,
  fee_breakdown = JSON_SET(
    COALESCE(CAST(NULLIF(fee_breakdown, '') AS JSON), JSON_OBJECT()),
    '$.process_fee', CAST(@fee_pct AS DECIMAL(10,4)),
    '$._calculated.total_fees', @total_fees,
    '$._calculated.gst_on_fees', @gst_on_fees,
    '$._calculated.total_deductions', @total_deductions,
    '$._calculated.disbursement_amount', @disbursement,
    '$._calculated.interest_amount', @interest,
    '$._calculated.total_repayment', @total_repayment,
    '$._calculated.fee_details', JSON_ARRAY(
      JSON_OBJECT(
        'fee_code', 'process_fee',
        'fee_name', 'Platform Fee',
        'fee_percent', CAST(@fee_pct AS DECIMAL(10,4)),
        'fee_amount', @total_fees
      )
    ),
    '$._calculated.fee_breakdown', JSON_ARRAY(
      JSON_OBJECT(
        'fee_code', 'process_fee',
        'fee_name', 'Platform Fee',
        'fee_percent', CAST(@fee_pct AS DECIMAL(10,4)),
        'fee_amount', @total_fees
      )
    )
  ),
  updated_at = NOW()
WHERE id = @app_id
  AND @ok_ids = 1
  AND @ok_status = 1
  AND @ok_approved = 1
LIMIT 1;

-- CAM live particulars
UPDATE tbl_application_cam
SET
  particulars_json = IF(
    @cam_final_foir IS NULL,
    JSON_SET(
      COALESCE(CAST(particulars_json AS JSON), JSON_OBJECT()),
      '$.loan_recommended', CAST(@new_amount AS CHAR),
      '$.admin_fee_amount', CAST(@cam_admin_fee AS CHAR),
      '$.gst_amount', CAST(@cam_gst_amt AS CHAR),
      '$.total_admin_fee', CAST(@cam_total_admin AS CHAR),
      '$.net_admin_fee', CAST(@cam_total_admin AS CHAR),
      '$.net_disb_amount', CAST(@cam_net_disb AS CHAR),
      '$.interest_amount', CAST(@cam_interest AS CHAR),
      '$.repay_amount', CAST(@cam_repay AS CHAR)
    ),
    JSON_SET(
      COALESCE(CAST(particulars_json AS JSON), JSON_OBJECT()),
      '$.loan_recommended', CAST(@new_amount AS CHAR),
      '$.admin_fee_amount', CAST(@cam_admin_fee AS CHAR),
      '$.gst_amount', CAST(@cam_gst_amt AS CHAR),
      '$.total_admin_fee', CAST(@cam_total_admin AS CHAR),
      '$.net_admin_fee', CAST(@cam_total_admin AS CHAR),
      '$.net_disb_amount', CAST(@cam_net_disb AS CHAR),
      '$.interest_amount', CAST(@cam_interest AS CHAR),
      '$.repay_amount', CAST(@cam_repay AS CHAR),
      '$.final_foir_pct', CAST(@cam_final_foir AS CHAR)
    )
  ),
  updated_at = NOW()
WHERE application_id = @app_id
  AND @ok_ids = 1
  AND @ok_status = 1
  AND @ok_approved = 1
LIMIT 1;

-- Latest CAM version snapshot (particulars nested)
UPDATE tbl_application_cam_versions v
JOIN (
  SELECT application_id, MAX(version_no) AS max_ver
  FROM tbl_application_cam_versions
  WHERE application_id = @app_id
  GROUP BY application_id
) latest
  ON latest.application_id = v.application_id
 AND latest.max_ver = v.version_no
SET
  v.snapshot_json = IF(
    @cam_final_foir IS NULL,
    JSON_SET(
      COALESCE(CAST(v.snapshot_json AS JSON), JSON_OBJECT()),
      '$.particulars.loan_recommended', CAST(@new_amount AS CHAR),
      '$.particulars.admin_fee_amount', CAST(@cam_admin_fee AS CHAR),
      '$.particulars.gst_amount', CAST(@cam_gst_amt AS CHAR),
      '$.particulars.total_admin_fee', CAST(@cam_total_admin AS CHAR),
      '$.particulars.net_admin_fee', CAST(@cam_total_admin AS CHAR),
      '$.particulars.net_disb_amount', CAST(@cam_net_disb AS CHAR),
      '$.particulars.interest_amount', CAST(@cam_interest AS CHAR),
      '$.particulars.repay_amount', CAST(@cam_repay AS CHAR)
    ),
    JSON_SET(
      COALESCE(CAST(v.snapshot_json AS JSON), JSON_OBJECT()),
      '$.particulars.loan_recommended', CAST(@new_amount AS CHAR),
      '$.particulars.admin_fee_amount', CAST(@cam_admin_fee AS CHAR),
      '$.particulars.gst_amount', CAST(@cam_gst_amt AS CHAR),
      '$.particulars.total_admin_fee', CAST(@cam_total_admin AS CHAR),
      '$.particulars.net_admin_fee', CAST(@cam_total_admin AS CHAR),
      '$.particulars.net_disb_amount', CAST(@cam_net_disb AS CHAR),
      '$.particulars.interest_amount', CAST(@cam_interest AS CHAR),
      '$.particulars.repay_amount', CAST(@cam_repay AS CHAR),
      '$.particulars.final_foir_pct', CAST(@cam_final_foir AS CHAR)
    )
  )
WHERE v.application_id = @app_id
  AND @ok_ids = 1
  AND @ok_status = 1
  AND @ok_approved = 1;

-- BRE runs: only rows still showing 50000
UPDATE tbl_bre_credit_runs
SET approved_amount = @new_amount
WHERE loan_application_id = @app_id
  AND ROUND(COALESCE(approved_amount, 0), 2) = ROUND(@old_amount, 2)
  AND @ok_ids = 1
  AND @ok_status = 1
  AND @ok_approved = 1;

-- Eligibility: only fields equal to 50000
UPDATE tbl_loan_eligibility_assessment
SET
  proposed_loan_amount = IF(ROUND(COALESCE(proposed_loan_amount, 0), 2) = ROUND(@old_amount, 2), @new_amount, proposed_loan_amount),
  final_eligible_amount = IF(ROUND(COALESCE(final_eligible_amount, 0), 2) = ROUND(@old_amount, 2), @new_amount, final_eligible_amount),
  income_eligible_amount = IF(ROUND(COALESCE(income_eligible_amount, 0), 2) = ROUND(@old_amount, 2), @new_amount, income_eligible_amount),
  bureau_eligible_amount = IF(ROUND(COALESCE(bureau_eligible_amount, 0), 2) = ROUND(@old_amount, 2), @new_amount, bureau_eligible_amount),
  updated_at = NOW()
WHERE application_id = @app_id
  AND @ok_ids = 1
  AND @ok_status = 1
  AND @ok_approved = 1
LIMIT 1;

-- =============================================================================
-- STEP 5 — VERIFY AFTER (inside transaction)
-- =============================================================================
SELECT
  'AFTER' AS phase,
  la.id AS application_id,
  la.application_status,
  la.recommended_loan_amount,
  la.approved_amount,
  la.interest_amount,
  la.processing_fee_percent,
  la.processing_fee_amount,
  la.total_deductions,
  la.disbursement_amount,
  la.total_repayment_amount,
  la.total_payable,
  la.fee_breakdown
FROM tbl_loan_applications la
WHERE la.id = @app_id;

SELECT
  'AFTER_CAM' AS phase,
  JSON_UNQUOTE(JSON_EXTRACT(particulars_json, '$.loan_recommended')) AS loan_recommended,
  JSON_UNQUOTE(JSON_EXTRACT(particulars_json, '$.admin_fee_amount')) AS admin_fee_amount,
  JSON_UNQUOTE(JSON_EXTRACT(particulars_json, '$.gst_amount')) AS gst_amount,
  JSON_UNQUOTE(JSON_EXTRACT(particulars_json, '$.total_admin_fee')) AS total_admin_fee,
  JSON_UNQUOTE(JSON_EXTRACT(particulars_json, '$.net_disb_amount')) AS net_disb_amount,
  JSON_UNQUOTE(JSON_EXTRACT(particulars_json, '$.interest_amount')) AS interest_amount,
  JSON_UNQUOTE(JSON_EXTRACT(particulars_json, '$.repay_amount')) AS repay_amount,
  JSON_UNQUOTE(JSON_EXTRACT(particulars_json, '$.final_foir_pct')) AS final_foir_pct
FROM tbl_application_cam
WHERE application_id = @app_id;

SELECT
  'AFTER_CAM_VERSION' AS phase,
  v.version_no,
  JSON_UNQUOTE(JSON_EXTRACT(v.snapshot_json, '$.particulars.loan_recommended')) AS snap_loan_recommended,
  JSON_UNQUOTE(JSON_EXTRACT(v.snapshot_json, '$.particulars.net_disb_amount')) AS snap_net_disb
FROM tbl_application_cam_versions v
WHERE v.application_id = @app_id
ORDER BY v.version_no DESC
LIMIT 1;

SELECT
  'AFTER_BRE' AS phase,
  id,
  approved_amount,
  final_verdict
FROM tbl_bre_credit_runs
WHERE loan_application_id = @app_id
ORDER BY id DESC
LIMIT 5;

SELECT
  'AFTER_ELIG' AS phase,
  proposed_loan_amount,
  final_eligible_amount,
  income_eligible_amount,
  bureau_eligible_amount
FROM tbl_loan_eligibility_assessment
WHERE application_id = @app_id;

-- =============================================================================
-- STEP 6 — END TRANSACTION
-- IMPORTANT: MySQL comments need a space after --
--   WRONG: --ROLLBACK
--   RIGHT: -- ROLLBACK
-- Use exactly ONE of the next two lines (the other must be a valid -- comment).
-- =============================================================================
COMMIT;
-- ROLLBACK;

-- Reminder: old 50k offer email/SMS is not retracted. Customer will see 30k in-app
-- after COMMIT. Optionally re-send offer from admin if needed.
