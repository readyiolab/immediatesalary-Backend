-- Migration 156: indexes for Payments Ledger and Collection Efficiency MIS.
-- Idempotent (information_schema + PREPARE; works with migrate.js).

SET @exist := (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_repayments' AND INDEX_NAME = 'idx_rep_loan_due');
SET @sqlstmt := IF(@exist = 0, 'ALTER TABLE `tbl_repayments` ADD INDEX `idx_rep_loan_due` (`loan_application_id`, `due_date`)', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @exist := (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_part_payments' AND INDEX_NAME = 'idx_pp_loan_status');
SET @sqlstmt := IF(@exist = 0, 'ALTER TABLE `tbl_part_payments` ADD INDEX `idx_pp_loan_status` (`loan_application_id`, `status`)', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;
