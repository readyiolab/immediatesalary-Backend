-- Easebuzz AutoCollect eNACH request/form state and presentment references.
SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_mandate_registrations' AND COLUMN_NAME = 'mandate_form');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_mandate_registrations` ADD COLUMN `mandate_form` JSON DEFAULT NULL AFTER `authorization_url`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_mandate_registrations' AND COLUMN_NAME = 'easebuzz_mandate_id');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_mandate_registrations` ADD COLUMN `easebuzz_mandate_id` varchar(100) DEFAULT NULL AFTER `mandate_form`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_repayments' AND COLUMN_NAME = 'easebuzz_debit_id');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_repayments` ADD COLUMN `easebuzz_debit_id` varchar(100) DEFAULT NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

ALTER TABLE `tbl_mandate_registrations` MODIFY COLUMN `provider` varchar(30) NOT NULL DEFAULT 'easebuzz';
