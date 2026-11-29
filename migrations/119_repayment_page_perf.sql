-- 119: Repayment page query covering indexes
-- Speeds GET /loan/repayment/active (user status lookup) and EMI list by loan.

SET @idx = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_repayments'
    AND INDEX_NAME = 'idx_rep_loan_emi'
);
SET @sql = IF(
  @idx = 0,
  'ALTER TABLE `tbl_repayments` ADD INDEX `idx_rep_loan_emi` (`loan_application_id`, `emi_number`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @idx = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_loan_applications'
    AND INDEX_NAME = 'idx_la_user_status_disbursed'
);
SET @sql = IF(
  @idx = 0,
  'ALTER TABLE `tbl_loan_applications` ADD INDEX `idx_la_user_status_disbursed` (`user_id`, `application_status`, `disbursed_at`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
