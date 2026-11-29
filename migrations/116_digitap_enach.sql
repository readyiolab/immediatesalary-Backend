-- Digitap eNACH columns (replaces Easebuzz for mandate + auto-debit).
-- Keep legacy Easebuzz columns for historical rows; stop writing them in app code.

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_mandate_registrations' AND COLUMN_NAME = 'nach_txn_id');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_mandate_registrations` ADD COLUMN `nach_txn_id` varchar(64) DEFAULT NULL AFTER `mandate_request_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_mandate_registrations' AND COLUMN_NAME = 'digitap_debit_id');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_mandate_registrations` ADD COLUMN `digitap_debit_id` varchar(64) DEFAULT NULL AFTER `nach_txn_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_mandate_registrations' AND COLUMN_NAME = 'authorization_url');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_mandate_registrations` ADD COLUMN `authorization_url` text DEFAULT NULL AFTER `access_key`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @idx = (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_mandate_registrations' AND INDEX_NAME = 'idx_mandate_nach_txn');
SET @sql = IF(@idx = 0, 'ALTER TABLE `tbl_mandate_registrations` ADD INDEX `idx_mandate_nach_txn` (`nach_txn_id`)', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_payment_transactions' AND COLUMN_NAME = 'digitap_debit_id');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_payment_transactions` ADD COLUMN `digitap_debit_id` varchar(64) DEFAULT NULL AFTER `easebuzz_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @idx = (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_payment_transactions' AND INDEX_NAME = 'idx_pay_digitap_debit');
SET @sql = IF(@idx = 0, 'ALTER TABLE `tbl_payment_transactions` ADD INDEX `idx_pay_digitap_debit` (`digitap_debit_id`)', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_repayments' AND COLUMN_NAME = 'digitap_debit_id');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_repayments` ADD COLUMN `digitap_debit_id` varchar(64) DEFAULT NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
