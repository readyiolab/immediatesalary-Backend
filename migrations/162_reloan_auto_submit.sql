-- Reloan: fresh Account Aggregator, then automatic submit. Additive and idempotent.

SET @exist := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_loan_applications' AND COLUMN_NAME = 'reloan_auto_submit');
SET @sqlstmt := IF(@exist = 0, 'ALTER TABLE `tbl_loan_applications` ADD COLUMN `reloan_auto_submit` VARCHAR(20) NULL DEFAULT NULL', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @exist := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_loan_applications' AND COLUMN_NAME = 'reloan_initiated_by');
SET @sqlstmt := IF(@exist = 0, 'ALTER TABLE `tbl_loan_applications` ADD COLUMN `reloan_initiated_by` VARCHAR(32) NULL DEFAULT NULL', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @exist := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_loan_applications' AND COLUMN_NAME = 'reloan_error');
SET @sqlstmt := IF(@exist = 0, 'ALTER TABLE `tbl_loan_applications` ADD COLUMN `reloan_error` VARCHAR(500) NULL DEFAULT NULL', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;
