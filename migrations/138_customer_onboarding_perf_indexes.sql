-- Migration 138: Customer Onboarding Performance Indexes
-- Covers queries executed during user onboarding steps & dashboard status checks
-- Safe to re-run: skips indexes that already exist

-- 1. Active application check and application lookups by user and status
SET @idx = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_loan_applications'
    AND INDEX_NAME = 'idx_la_user_status_created'
);
SET @sql = IF(
  @idx = 0,
  'ALTER TABLE `tbl_loan_applications` ADD INDEX `idx_la_user_status_created` (`user_id`, `application_status`, `created_at`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 2. Salary slips: lookups by user during onboarding before draft application exists
SET @idx = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_salary_slips'
    AND INDEX_NAME = 'idx_ss_user_created'
);
SET @sql = IF(
  @idx = 0,
  'ALTER TABLE `tbl_salary_slips` ADD INDEX `idx_ss_user_created` (`user_id`, `created_at`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 3. Bank statements: lookups by user during onboarding
SET @idx = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_bank_statements'
    AND INDEX_NAME = 'idx_bs_user_created'
);
SET @sql = IF(
  @idx = 0,
  'ALTER TABLE `tbl_bank_statements` ADD INDEX `idx_bs_user_created` (`user_id`, `created_at`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 4. Residence proofs: lookups by user and verification status during onboarding
SET @idx = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_residence_proofs'
    AND INDEX_NAME = 'idx_rp_user_status_created'
);
SET @sql = IF(
  @idx = 0,
  'ALTER TABLE `tbl_residence_proofs` ADD INDEX `idx_rp_user_status_created` (`user_id`, `verification_status`, `created_at`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 5. Reference details: lookups by user during onboarding
SET @idx = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_reference_details'
    AND INDEX_NAME = 'idx_ref_user_created'
);
SET @sql = IF(
  @idx = 0,
  'ALTER TABLE `tbl_reference_details` ADD INDEX `idx_ref_user_created` (`user_id`, `created_at`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 6. Application steps: step status fetching by user and loan application id
SET @idx = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_application_steps'
    AND INDEX_NAME = 'idx_app_steps_user_loan_completed'
);
SET @sql = IF(
  @idx = 0,
  'ALTER TABLE `tbl_application_steps` ADD INDEX `idx_app_steps_user_loan_completed` (`user_id`, `loan_application_id`, `completed_at`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
