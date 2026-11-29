-- Drop leftover Easebuzz columns/settings. Mandates and auto-debit use Digitap eNACH.
-- Safe to re-run.

-- Mandate: unused Easebuzz fields (always null for Digitap rows)
SET @idx = (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_mandate_registrations' AND INDEX_NAME = 'idx_mandate_easebuzz');
SET @sql = IF(@idx > 0, 'ALTER TABLE `tbl_mandate_registrations` DROP INDEX `idx_mandate_easebuzz`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_mandate_registrations' AND COLUMN_NAME = 'easebuzz_id');
SET @sql = IF(@col > 0, 'ALTER TABLE `tbl_mandate_registrations` DROP COLUMN `easebuzz_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_mandate_registrations' AND COLUMN_NAME = 'auto_debit_access_key');
SET @sql = IF(@col > 0, 'ALTER TABLE `tbl_mandate_registrations` DROP COLUMN `auto_debit_access_key`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- Payments: unused Easebuzz id + index
SET @idx = (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_payment_transactions' AND INDEX_NAME = 'idx_pay_easebuzz');
SET @sql = IF(@idx > 0, 'ALTER TABLE `tbl_payment_transactions` DROP INDEX `idx_pay_easebuzz`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_payment_transactions' AND COLUMN_NAME = 'easebuzz_id');
SET @sql = IF(@col > 0, 'ALTER TABLE `tbl_payment_transactions` DROP COLUMN `easebuzz_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_payment_transactions' AND COLUMN_NAME = 'merchant_debit_id');
SET @sql = IF(@col > 0, 'ALTER TABLE `tbl_payment_transactions` DROP COLUMN `merchant_debit_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- Default new payment rows to Digitap
SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_payment_transactions' AND COLUMN_NAME = 'provider');
SET @sql = IF(@col > 0, 'ALTER TABLE `tbl_payment_transactions` MODIFY COLUMN `provider` varchar(30) NOT NULL DEFAULT ''digitap''', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_mandate_registrations' AND COLUMN_NAME = 'provider');
SET @sql = IF(@col > 0, 'ALTER TABLE `tbl_mandate_registrations` MODIFY COLUMN `provider` varchar(30) NOT NULL DEFAULT ''digitap''', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

DELETE FROM `tbl_settings`
WHERE `setting_key` IN ('easebuzz_merchant_key', 'easebuzz_merchant_salt');
