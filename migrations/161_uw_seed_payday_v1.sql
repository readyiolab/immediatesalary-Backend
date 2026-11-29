-- Seed payday underwriting v1. Idempotent. Ticket and tenure follow SALARY_ADVANCE (2000-50000, 5-45 days).

INSERT IGNORE INTO `tbl_uw_reason_codes` (`code`, `severity`, `customer_text`, `internal_text`, `sort_weight`)
SELECT * FROM (
  SELECT 'R_AGE_OUT_OF_RANGE' AS code, 'knockout' AS severity, 'This loan is not available for your age.' AS customer_text, 'Age is outside the permitted range.' AS internal_text, 10 AS sort_weight
  UNION ALL SELECT 'R_WRITE_OFF', 'knockout', 'We cannot offer this loan based on your credit history.', 'Bureau tradeline shows a write-off.', 20
  UNION ALL SELECT 'R_SEVERE_DELINQUENCY', 'knockout', 'We cannot offer this loan based on your credit history.', '90+ DPD in the last 24 months.', 30
  UNION ALL SELECT 'R_FRAUD', 'knockout', 'We cannot complete this application.', 'Blacklist or blocked-identifier hit.', 40
  UNION ALL SELECT 'R_DUPLICATE_IDENTITY', 'knockout', 'We cannot complete this application.', 'PAN, mobile, or device linked to another customer.', 50
  UNION ALL SELECT 'R_NON_SERVICEABLE', 'knockout', 'We do not serve this location yet.', 'Pincode, city, or state is not serviceable.', 60
  UNION ALL SELECT 'R_HIGH_ENQUIRIES', 'refer', 'We need a manual review of recent credit enquiries.', 'More than 5 bureau enquiries in 30 days.', 70
  UNION ALL SELECT 'R_NTC_HIGH_TICKET', 'refer', 'We need a manual review for this loan amount.', 'New-to-credit customer requested above the NTC review amount.', 80
  UNION ALL SELECT 'R_INCOME_VARIANCE', 'refer', 'We need a manual review of your salary credits.', 'Salary credit variance is above the review threshold.', 90
  UNION ALL SELECT 'R_BUREAU_UNAVAILABLE', 'refer', 'We could not read the credit report. Please try again shortly.', 'CRIF fetch failed or returned no usable report.', 100
  UNION ALL SELECT 'R_BUREAU_STALE', 'refer', 'We need a fresh credit report before deciding.', 'Stored CRIF report is older than the policy age.', 110
  UNION ALL SELECT 'R_AA_UNAVAILABLE', 'refer', 'We could not read the bank statement. Please connect your account again.', 'Account Aggregator report missing or unusable.', 120
  UNION ALL SELECT 'R_AA_STALE', 'refer', 'We need a fresh bank statement before deciding.', 'AA data is older than the policy age or has no fetch time.', 130
  UNION ALL SELECT 'R_PROFILE_INCOMPLETE', 'refer', 'We need a few more details before deciding.', 'Age or requested amount is missing.', 140
  UNION ALL SELECT 'R_POLICY_MISSING', 'refer', 'We need a manual review before we can offer a limit.', 'No policy row for this band and employment type.', 150
  UNION ALL SELECT 'R_BAND_E', 'knockout', 'We cannot offer this loan on the current assessment.', 'Score is below band D.', 160
  UNION ALL SELECT 'R_BAND_D', 'refer', 'We need a manual review before offering this loan.', 'Score is in band D.', 170
  UNION ALL SELECT 'R_INSUFFICIENT_CAPACITY', 'capacity', 'The amount we can offer is below the minimum loan size.', 'Sanction limit is below the minimum ticket.', 180
) AS seed;

INSERT IGNORE INTO `tbl_uw_rule_sets`
  (`code`, `version`, `name`, `product_code`, `status`, `band_cutoffs`, `notes`)
SELECT 'PAYDAY_V1', 1, 'Payday salary advance v1', 'SALARY_ADVANCE', 'ACTIVE',
  CAST('{"A":110,"B":80,"C":50,"D":20}' AS JSON),
  'Seeded baseline. Ticket 2000-50000 and tenure 5-45 days follow the salary-advance product.';

INSERT IGNORE INTO `tbl_uw_rules` (`rule_set_id`, `stage`, `code`, `logic_json`, `points`, `reason_code`, `priority`, `is_active`)
SELECT s.id, 'knockout', 'K_AGE_MIN', CAST('{"<":[{"var":"age"},21]}' AS JSON), NULL, 'R_AGE_OUT_OF_RANGE', 10, 1
FROM `tbl_uw_rule_sets` s
WHERE s.code = 'PAYDAY_V1' AND s.version = 1;

INSERT IGNORE INTO `tbl_uw_rules` (`rule_set_id`, `stage`, `code`, `logic_json`, `points`, `reason_code`, `priority`, `is_active`)
SELECT s.id, 'knockout', 'K_AGE_MAX', CAST('{">":[{"var":"age"},58]}' AS JSON), NULL, 'R_AGE_OUT_OF_RANGE', 11, 1
FROM `tbl_uw_rule_sets` s
WHERE s.code = 'PAYDAY_V1' AND s.version = 1;

INSERT IGNORE INTO `tbl_uw_rules` (`rule_set_id`, `stage`, `code`, `logic_json`, `points`, `reason_code`, `priority`, `is_active`)
SELECT s.id, 'knockout', 'K_WRITE_OFF', CAST('{"==":[{"var":"write_off_flag"},1]}' AS JSON), NULL, 'R_WRITE_OFF', 20, 1
FROM `tbl_uw_rule_sets` s
WHERE s.code = 'PAYDAY_V1' AND s.version = 1;

INSERT IGNORE INTO `tbl_uw_rules` (`rule_set_id`, `stage`, `code`, `logic_json`, `points`, `reason_code`, `priority`, `is_active`)
SELECT s.id, 'knockout', 'K_DPD90', CAST('{">":[{"var":"dpd_90_24m"},0]}' AS JSON), NULL, 'R_SEVERE_DELINQUENCY', 21, 1
FROM `tbl_uw_rule_sets` s
WHERE s.code = 'PAYDAY_V1' AND s.version = 1;

INSERT IGNORE INTO `tbl_uw_rules` (`rule_set_id`, `stage`, `code`, `logic_json`, `points`, `reason_code`, `priority`, `is_active`)
SELECT s.id, 'knockout', 'K_FRAUD', CAST('{"==":[{"var":"fraud_hit"},1]}' AS JSON), NULL, 'R_FRAUD', 30, 1
FROM `tbl_uw_rule_sets` s
WHERE s.code = 'PAYDAY_V1' AND s.version = 1;

INSERT IGNORE INTO `tbl_uw_rules` (`rule_set_id`, `stage`, `code`, `logic_json`, `points`, `reason_code`, `priority`, `is_active`)
SELECT s.id, 'knockout', 'K_DUPLICATE', CAST('{"==":[{"var":"duplicate_hit"},1]}' AS JSON), NULL, 'R_DUPLICATE_IDENTITY', 31, 1
FROM `tbl_uw_rule_sets` s
WHERE s.code = 'PAYDAY_V1' AND s.version = 1;

INSERT IGNORE INTO `tbl_uw_rules` (`rule_set_id`, `stage`, `code`, `logic_json`, `points`, `reason_code`, `priority`, `is_active`)
SELECT s.id, 'knockout', 'K_PINCODE', CAST('{"==":[{"var":"pincode_serviceable"},0]}' AS JSON), NULL, 'R_NON_SERVICEABLE', 40, 1
FROM `tbl_uw_rule_sets` s
WHERE s.code = 'PAYDAY_V1' AND s.version = 1;

INSERT IGNORE INTO `tbl_uw_rules` (`rule_set_id`, `stage`, `code`, `logic_json`, `points`, `reason_code`, `priority`, `is_active`)
SELECT s.id, 'score', 'S_BUREAU_HIGH', CAST('{">=":[{"var":"bureau_score"},750]}' AS JSON), 45, NULL, 10, 1
FROM `tbl_uw_rule_sets` s
WHERE s.code = 'PAYDAY_V1' AND s.version = 1;

INSERT IGNORE INTO `tbl_uw_rules` (`rule_set_id`, `stage`, `code`, `logic_json`, `points`, `reason_code`, `priority`, `is_active`)
SELECT s.id, 'score', 'S_BUREAU_MID', CAST('{"and":[{">=":[{"var":"bureau_score"},650]},{"<":[{"var":"bureau_score"},750]}]}' AS JSON), 25, NULL, 11, 1
FROM `tbl_uw_rule_sets` s
WHERE s.code = 'PAYDAY_V1' AND s.version = 1;

INSERT IGNORE INTO `tbl_uw_rules` (`rule_set_id`, `stage`, `code`, `logic_json`, `points`, `reason_code`, `priority`, `is_active`)
SELECT s.id, 'score', 'S_LOW_ENQUIRY', CAST('{"<=":[{"var":"enquiries_30d"},2]}' AS JSON), 20, NULL, 20, 1
FROM `tbl_uw_rule_sets` s
WHERE s.code = 'PAYDAY_V1' AND s.version = 1;

INSERT IGNORE INTO `tbl_uw_rules` (`rule_set_id`, `stage`, `code`, `logic_json`, `points`, `reason_code`, `priority`, `is_active`)
SELECT s.id, 'score', 'S_SALARY_REGULAR', CAST('{">=":[{"var":"salary_regularity_score"},70]}' AS JSON), 25, NULL, 30, 1
FROM `tbl_uw_rule_sets` s
WHERE s.code = 'PAYDAY_V1' AND s.version = 1;

INSERT IGNORE INTO `tbl_uw_rules` (`rule_set_id`, `stage`, `code`, `logic_json`, `points`, `reason_code`, `priority`, `is_active`)
SELECT s.id, 'score', 'S_REPAY_CLEAN', CAST('{"and":[{"==":[{"var":"bounce_count_3m"},0]},{"==":[{"var":"max_dpd_internal"},0]}]}' AS JSON), 25, NULL, 40, 1
FROM `tbl_uw_rule_sets` s
WHERE s.code = 'PAYDAY_V1' AND s.version = 1;

INSERT IGNORE INTO `tbl_uw_rules` (`rule_set_id`, `stage`, `code`, `logic_json`, `points`, `reason_code`, `priority`, `is_active`)
SELECT s.id, 'refer', 'RUL_ENQUIRIES', CAST('{">":[{"var":"enquiries_30d"},5]}' AS JSON), NULL, 'R_HIGH_ENQUIRIES', 50, 1
FROM `tbl_uw_rule_sets` s
WHERE s.code = 'PAYDAY_V1' AND s.version = 1;

INSERT IGNORE INTO `tbl_uw_rules` (`rule_set_id`, `stage`, `code`, `logic_json`, `points`, `reason_code`, `priority`, `is_active`)
SELECT s.id, 'refer', 'RUL_NTC_TICKET', CAST('{"and":[{"==":[{"var":"is_ntc"},1]},{">":[{"var":"requested_amount"},10000]}]}' AS JSON), NULL, 'R_NTC_HIGH_TICKET', 51, 1
FROM `tbl_uw_rule_sets` s
WHERE s.code = 'PAYDAY_V1' AND s.version = 1;

INSERT IGNORE INTO `tbl_uw_rules` (`rule_set_id`, `stage`, `code`, `logic_json`, `points`, `reason_code`, `priority`, `is_active`)
SELECT s.id, 'refer', 'RUL_VARIANCE', CAST('{">":[{"var":"salary_variance_pct"},25]}' AS JSON), NULL, 'R_INCOME_VARIANCE', 52, 1
FROM `tbl_uw_rule_sets` s
WHERE s.code = 'PAYDAY_V1' AND s.version = 1;

INSERT IGNORE INTO `tbl_uw_policy_matrix` (
  `rule_set_id`, `band`, `employment_type`, `pct_of_salary`, `max_total_obligation_pct`,
  `product_max`, `product_min`, `min_ticket`, `max_ticket`, `limit_step`,
  `daily_interest_pct`, `processing_fee_pct`, `balance_multiplier`, `ntc_cap`,
  `aa_max_age_days`, `bureau_max_age_days`, `min_tenure_days`, `max_tenure_days`,
  `fee_in_burden`, `params`
)
SELECT s.id, seed.band, seed.employment_type, seed.pct_of_salary, seed.max_total_obligation_pct,
  seed.product_max, 2000.00, 2000.00, 50000.00, 500.00,
  seed.daily_interest_pct, 10.0000, 3.0000, seed.ntc_cap,
  15, 30, 5, 45, 1, CAST(seed.params AS JSON)
FROM `tbl_uw_rule_sets` s
JOIN (
  SELECT 'A' AS band, 'salaried' AS employment_type, 0.4000 AS pct_of_salary, 0.5000 AS max_total_obligation_pct, 50000.00 AS product_max, 0.8000 AS daily_interest_pct, 8000.00 AS ntc_cap, '{"haircut_table":[{"min_regularity":80,"min_months":3,"multiplier":1},{"min_regularity":60,"min_months":2,"multiplier":0.9},{"min_regularity":0,"min_months":0,"multiplier":0.75}]}' AS params
  UNION ALL SELECT 'B', 'salaried', 0.3500, 0.4500, 35000.00, 1.0000, 6000.00, '{"haircut_table":[{"min_regularity":80,"min_months":3,"multiplier":1},{"min_regularity":60,"min_months":2,"multiplier":0.9},{"min_regularity":0,"min_months":0,"multiplier":0.75}]}'
  UNION ALL SELECT 'C', 'salaried', 0.3000, 0.4000, 20000.00, 1.2000, 4000.00, '{"haircut_table":[{"min_regularity":80,"min_months":3,"multiplier":1},{"min_regularity":60,"min_months":2,"multiplier":0.9},{"min_regularity":0,"min_months":0,"multiplier":0.75}]}'
  UNION ALL SELECT 'D', 'salaried', 0.2500, 0.3500, 10000.00, 1.5000, 3000.00, '{"haircut_table":[{"min_regularity":80,"min_months":3,"multiplier":1},{"min_regularity":60,"min_months":2,"multiplier":0.9},{"min_regularity":0,"min_months":0,"multiplier":0.75}]}'
  UNION ALL SELECT 'A', 'self_employed', 0.3000, 0.4000, 30000.00, 1.0000, 5000.00, '{"haircut_table":[{"min_regularity":80,"min_months":3,"multiplier":0.85},{"min_regularity":60,"min_months":2,"multiplier":0.7},{"min_regularity":0,"min_months":0,"multiplier":0.55}]}'
  UNION ALL SELECT 'B', 'self_employed', 0.2500, 0.3500, 20000.00, 1.2000, 4000.00, '{"haircut_table":[{"min_regularity":80,"min_months":3,"multiplier":0.85},{"min_regularity":60,"min_months":2,"multiplier":0.7},{"min_regularity":0,"min_months":0,"multiplier":0.55}]}'
  UNION ALL SELECT 'C', 'self_employed', 0.2000, 0.3000, 12000.00, 1.4000, 3000.00, '{"haircut_table":[{"min_regularity":80,"min_months":3,"multiplier":0.85},{"min_regularity":60,"min_months":2,"multiplier":0.7},{"min_regularity":0,"min_months":0,"multiplier":0.55}]}'
  UNION ALL SELECT 'D', 'self_employed', 0.1500, 0.2500, 5000.00, 1.6000, 2000.00, '{"haircut_table":[{"min_regularity":80,"min_months":3,"multiplier":0.85},{"min_regularity":60,"min_months":2,"multiplier":0.7},{"min_regularity":0,"min_months":0,"multiplier":0.55}]}'
) seed
WHERE s.code = 'PAYDAY_V1' AND s.version = 1;

INSERT IGNORE INTO `tbl_uw_limit_ladder` (`rule_set_id`, `completed_loans`, `max_limit`, `is_open_ended`)
SELECT s.id, seed.completed_loans, seed.max_limit, seed.is_open_ended
FROM `tbl_uw_rule_sets` s
JOIN (
  SELECT 0 AS completed_loans, 5000.00 AS max_limit, 0 AS is_open_ended
  UNION ALL SELECT 1, 10000.00, 0
  UNION ALL SELECT 2, 20000.00, 0
  UNION ALL SELECT 3, 35000.00, 0
  UNION ALL SELECT 4, 50000.00, 1
) seed
WHERE s.code = 'PAYDAY_V1' AND s.version = 1;

INSERT IGNORE INTO `tbl_uw_override_authority` (`role_code`, `max_limit`, `allowed_outcomes`, `can_increase`)
VALUES
  ('super_admin', 50000.00, CAST('["APPROVE","APPROVE_REDUCED","REFER","DECLINE"]' AS JSON), 1),
  ('underwriter', 30000.00, CAST('["APPROVE","APPROVE_REDUCED","REFER","DECLINE"]' AS JSON), 1),
  ('credit_manager', 10000.00, CAST('["REFER","DECLINE"]' AS JSON), 0);
