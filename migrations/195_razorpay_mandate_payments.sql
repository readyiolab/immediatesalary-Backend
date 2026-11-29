-- Razorpay eNACH + Pay Now columns (safe to re-run)
-- MySQL: ADD COLUMN IF NOT EXISTS is not portable — use information_schema checks.

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_mandate_registrations' AND COLUMN_NAME = 'razorpay_customer_id');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_mandate_registrations` ADD COLUMN `razorpay_customer_id` VARCHAR(64) NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_mandate_registrations' AND COLUMN_NAME = 'razorpay_token_id');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_mandate_registrations` ADD COLUMN `razorpay_token_id` VARCHAR(64) NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_mandate_registrations' AND COLUMN_NAME = 'razorpay_invoice_id');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_mandate_registrations` ADD COLUMN `razorpay_invoice_id` VARCHAR(64) NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_repayments' AND COLUMN_NAME = 'razorpay_order_id');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_repayments` ADD COLUMN `razorpay_order_id` VARCHAR(64) NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_repayments' AND COLUMN_NAME = 'razorpay_payment_id');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_repayments` ADD COLUMN `razorpay_payment_id` VARCHAR(64) NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_repayments' AND COLUMN_NAME = 'razorpay_payment_link_id');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_repayments` ADD COLUMN `razorpay_payment_link_id` VARCHAR(64) NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_payment_transactions' AND COLUMN_NAME = 'razorpay_order_id');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_payment_transactions` ADD COLUMN `razorpay_order_id` VARCHAR(64) NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_payment_transactions' AND COLUMN_NAME = 'razorpay_payment_id');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_payment_transactions` ADD COLUMN `razorpay_payment_id` VARCHAR(64) NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_payment_transactions' AND COLUMN_NAME = 'razorpay_payment_link_id');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_payment_transactions` ADD COLUMN `razorpay_payment_link_id` VARCHAR(64) NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @idx = (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_mandate_registrations' AND INDEX_NAME = 'idx_mandate_rzp_token');
SET @sql = IF(@idx = 0, 'ALTER TABLE `tbl_mandate_registrations` ADD INDEX `idx_mandate_rzp_token` (`razorpay_token_id`)', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @idx = (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_payment_transactions' AND INDEX_NAME = 'idx_pay_rzp_order');
SET @sql = IF(@idx = 0, 'ALTER TABLE `tbl_payment_transactions` ADD INDEX `idx_pay_rzp_order` (`razorpay_order_id`)', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
