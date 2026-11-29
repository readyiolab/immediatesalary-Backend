-- Migration 057: Loan list, BRE, and dashboard query performance
-- Safe to re-run: skips indexes that already exist (MySQL 8+ / MariaDB 10.5+)

-- Repayments: pending due lookup per application
SET @idx_exists = (
  SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_repayments' AND index_name = 'idx_repayments_pending_due'
);
SET @sql = IF(@idx_exists = 0,
  'CREATE INDEX idx_repayments_pending_due ON tbl_repayments (status, loan_application_id, due_date)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- Loan applications: user + status list
SET @idx_exists = (
  SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_loan_applications' AND index_name = 'idx_loan_apps_user_status_created'
);
SET @sql = IF(@idx_exists = 0,
  'CREATE INDEX idx_loan_apps_user_status_created ON tbl_loan_applications (user_id, application_status, created_at)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- Profiles: PAN / mobile uniqueness (eligibility + BRE dedupe)
SET @idx_exists = (
  SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_user_profiles' AND index_name = 'idx_profiles_pancard'
);
SET @sql = IF(@idx_exists = 0,
  'CREATE INDEX idx_profiles_pancard ON tbl_user_profiles (pancard)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @idx_exists = (
  SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_user_profiles' AND index_name = 'idx_profiles_mobile'
);
SET @sql = IF(@idx_exists = 0,
  'CREATE INDEX idx_profiles_mobile ON tbl_user_profiles (mobile)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- BRE evaluations: history by application
SET @idx_exists = (
  SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_bre_evaluations' AND index_name = 'idx_bre_eval_app_evaluated'
);
SET @sql = IF(@idx_exists = 0,
  'CREATE INDEX idx_bre_eval_app_evaluated ON tbl_bre_evaluations (loan_application_id, evaluated_at)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- Application steps: progress by user + application
SET @idx_exists = (
  SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_application_steps' AND index_name = 'idx_app_steps_user_app'
);
SET @sql = IF(@idx_exists = 0,
  'CREATE INDEX idx_app_steps_user_app ON tbl_application_steps (user_id, loan_application_id, step_status)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
