-- Migration 088: Dashboard / repayment date indexes for production-scale aggregates
-- Safe to re-run: skips indexes that already exist

-- Paid repayments grouped by month (dashboard chart + MoM)
SET @idx = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_repayments'
    AND INDEX_NAME = 'idx_rep_status_paid_at'
);
SET @sql = IF(
  @idx = 0,
  'ALTER TABLE `tbl_repayments` ADD INDEX `idx_rep_status_paid_at` (`status`, `paid_at`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- Status GROUP BY with approved_amount covering (dashboard lifetime disbursed)
SET @idx = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_loan_applications'
    AND INDEX_NAME = 'idx_la_status_approved'
);
SET @sql = IF(
  @idx = 0,
  'ALTER TABLE `tbl_loan_applications` ADD INDEX `idx_la_status_approved` (`application_status`, `approved_amount`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
