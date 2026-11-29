-- Easebuzz payment transactions + mandate provider columns
-- Safe to re-run

CREATE TABLE IF NOT EXISTS `tbl_payment_transactions` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `provider` varchar(30) NOT NULL DEFAULT 'easebuzz',
  `txn_type` enum('mandate_auth','auto_debit','one_time') NOT NULL,
  `loan_application_id` int(10) unsigned DEFAULT NULL,
  `repayment_id` int(10) unsigned DEFAULT NULL,
  `user_id` int(10) unsigned DEFAULT NULL,
  `merchant_txnid` varchar(100) NOT NULL,
  `merchant_debit_id` varchar(100) DEFAULT NULL,
  `easebuzz_id` varchar(100) DEFAULT NULL,
  `amount` decimal(12,2) NOT NULL DEFAULT 0.00,
  `status` varchar(50) NOT NULL DEFAULT 'initiated',
  `payment_mode` varchar(50) DEFAULT NULL,
  `bank_ref_num` varchar(100) DEFAULT NULL,
  `error_code` varchar(100) DEFAULT NULL,
  `error_message` text DEFAULT NULL,
  `request_payload` json DEFAULT NULL,
  `response_payload` json DEFAULT NULL,
  `webhook_payload` json DEFAULT NULL,
  `webhook_event_id` varchar(150) DEFAULT NULL,
  `created_at` datetime DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_merchant_txnid` (`merchant_txnid`),
  UNIQUE KEY `uq_webhook_event_id` (`webhook_event_id`),
  KEY `idx_pay_app` (`loan_application_id`),
  KEY `idx_pay_repay` (`repayment_id`),
  KEY `idx_pay_user` (`user_id`),
  KEY `idx_pay_status` (`status`),
  KEY `idx_pay_easebuzz` (`easebuzz_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_mandate_registrations' AND COLUMN_NAME = 'provider');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_mandate_registrations` ADD COLUMN `provider` varchar(30) NOT NULL DEFAULT ''easebuzz'' AFTER `mandate_request_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_mandate_registrations' AND COLUMN_NAME = 'customer_authentication_id');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_mandate_registrations` ADD COLUMN `customer_authentication_id` varchar(100) DEFAULT NULL AFTER `umrn`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_mandate_registrations' AND COLUMN_NAME = 'auto_debit_access_key');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_mandate_registrations` ADD COLUMN `auto_debit_access_key` varchar(150) DEFAULT NULL AFTER `customer_authentication_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_mandate_registrations' AND COLUMN_NAME = 'easebuzz_id');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_mandate_registrations` ADD COLUMN `easebuzz_id` varchar(100) DEFAULT NULL AFTER `auto_debit_access_key`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_mandate_registrations' AND COLUMN_NAME = 'access_key');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_mandate_registrations` ADD COLUMN `access_key` varchar(150) DEFAULT NULL AFTER `easebuzz_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_mandate_registrations' AND COLUMN_NAME = 'provider_response');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_mandate_registrations` ADD COLUMN `provider_response` json DEFAULT NULL AFTER `digio_response`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @idx = (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_mandate_registrations' AND INDEX_NAME = 'idx_mandate_customer_auth');
SET @sql = IF(@idx = 0, 'ALTER TABLE `tbl_mandate_registrations` ADD INDEX `idx_mandate_customer_auth` (`customer_authentication_id`)', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
