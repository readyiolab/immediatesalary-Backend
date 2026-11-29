-- Migration 174: Performance Audit & Optimization Indexes
-- Safe to re-run: idempotently adds covering indexes for high-frequency dashboard aggregates & customer onboarding

-- 1. Ledger recovery covering index for dashboard & analytics cash-in totals
SET @idx = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_ledger_entries'
    AND INDEX_NAME = 'idx_ledger_recovery_perf'
);
SET @sql = IF(
  @idx = 0,
  'ALTER TABLE `tbl_ledger_entries` ADD INDEX `idx_ledger_recovery_perf` (`account_name`, `entry_type`, `created_at`, `debit`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 2. Loan applications covering index for monthly disbursement aggregates
SET @idx = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_loan_applications'
    AND INDEX_NAME = 'idx_la_status_disbursed_perf'
);
SET @sql = IF(
  @idx = 0,
  'ALTER TABLE `tbl_loan_applications` ADD INDEX `idx_la_status_disbursed_perf` (`application_status`, `disbursed_at`, `disbursement_amount`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 3. User profiles covering index for user eligibility & fast dashboard status checks
SET @idx = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_user_profiles'
    AND INDEX_NAME = 'idx_up_user_eligibility_perf'
);
SET @sql = IF(
  @idx = 0,
  'ALTER TABLE `tbl_user_profiles` ADD INDEX `idx_up_user_eligibility_perf` (`user_id`, `eligibility_status`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
