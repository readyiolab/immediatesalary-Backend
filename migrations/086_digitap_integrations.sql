-- Migration 086: Digitap CRIF + Bank Data integration metadata

-- tbl_cibil_reports: Digitap CRIF provider metadata + private PDF storage
SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_cibil_reports' AND COLUMN_NAME = 'loan_application_id');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_cibil_reports` ADD COLUMN `loan_application_id` INT UNSIGNED NULL AFTER `user_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_cibil_reports' AND COLUMN_NAME = 'provider');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_cibil_reports` ADD COLUMN `provider` VARCHAR(32) NULL DEFAULT ''digitap_crif'' AFTER `report_fetched_via`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_cibil_reports' AND COLUMN_NAME = 'provider_result_code');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_cibil_reports` ADD COLUMN `provider_result_code` INT NULL AFTER `provider`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_cibil_reports' AND COLUMN_NAME = 'provider_request_id');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_cibil_reports` ADD COLUMN `provider_request_id` VARCHAR(128) NULL AFTER `provider_result_code`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_cibil_reports' AND COLUMN_NAME = 'client_ref_num');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_cibil_reports` ADD COLUMN `client_ref_num` VARCHAR(100) NULL AFTER `provider_request_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_cibil_reports' AND COLUMN_NAME = 'http_status');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_cibil_reports` ADD COLUMN `http_status` INT NULL AFTER `client_ref_num`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_cibil_reports' AND COLUMN_NAME = 'pdf_storage_key');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_cibil_reports` ADD COLUMN `pdf_storage_key` VARCHAR(500) NULL AFTER `http_status`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_cibil_reports' AND COLUMN_NAME = 'pdf_checksum');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_cibil_reports` ADD COLUMN `pdf_checksum` VARCHAR(64) NULL AFTER `pdf_storage_key`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_cibil_reports' AND COLUMN_NAME = 'pdf_stored_at');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_cibil_reports` ADD COLUMN `pdf_stored_at` TIMESTAMP NULL AFTER `pdf_checksum`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @idx = (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_cibil_reports' AND INDEX_NAME = 'idx_cibil_user_created');
SET @sql = IF(@idx = 0, 'ALTER TABLE `tbl_cibil_reports` ADD INDEX `idx_cibil_user_created` (`user_id`, `created_at`)', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @idx = (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_cibil_reports' AND INDEX_NAME = 'idx_cibil_provider_request');
SET @sql = IF(@idx = 0, 'ALTER TABLE `tbl_cibil_reports` ADD INDEX `idx_cibil_provider_request` (`provider`, `provider_request_id`)', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- Widen AA consent status enum for Digitap lifecycle
ALTER TABLE `tbl_aa_consent_sessions`
  MODIFY COLUMN `status` ENUM(
    'pending','in_progress','granted','denied','timeout','report_ready','failed'
  ) NOT NULL DEFAULT 'pending';

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_aa_consent_sessions' AND COLUMN_NAME = 'provider');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_aa_consent_sessions` ADD COLUMN `provider` VARCHAR(32) NULL DEFAULT ''digitap'' AFTER `user_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_aa_consent_sessions' AND COLUMN_NAME = 'provider_request_id');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_aa_consent_sessions` ADD COLUMN `provider_request_id` VARCHAR(128) NULL AFTER `consent_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_aa_consent_sessions' AND COLUMN_NAME = 'provider_txn_id');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_aa_consent_sessions` ADD COLUMN `provider_txn_id` VARCHAR(128) NULL AFTER `provider_request_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_aa_consent_sessions' AND COLUMN_NAME = 'client_ref_num');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_aa_consent_sessions` ADD COLUMN `client_ref_num` VARCHAR(100) NULL AFTER `provider_txn_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_aa_consent_sessions' AND COLUMN_NAME = 'hosted_url');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_aa_consent_sessions` ADD COLUMN `hosted_url` TEXT NULL AFTER `client_ref_num`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_aa_consent_sessions' AND COLUMN_NAME = 'provider_status');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_aa_consent_sessions` ADD COLUMN `provider_status` VARCHAR(64) NULL AFTER `hosted_url`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_aa_consent_sessions' AND COLUMN_NAME = 'provider_code');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_aa_consent_sessions` ADD COLUMN `provider_code` VARCHAR(64) NULL AFTER `provider_status`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_aa_consent_sessions' AND COLUMN_NAME = 'callback_type');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_aa_consent_sessions` ADD COLUMN `callback_type` VARCHAR(64) NULL AFTER `provider_code`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_aa_consent_sessions' AND COLUMN_NAME = 'raw_status_json');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_aa_consent_sessions` ADD COLUMN `raw_status_json` LONGTEXT NULL AFTER `callback_type`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_aa_consent_sessions' AND COLUMN_NAME = 'raw_report_json');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_aa_consent_sessions` ADD COLUMN `raw_report_json` LONGTEXT NULL AFTER `raw_status_json`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_aa_consent_sessions' AND COLUMN_NAME = 'report_subtype');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_aa_consent_sessions` ADD COLUMN `report_subtype` VARCHAR(32) NULL DEFAULT ''type1'' AFTER `raw_report_json`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_aa_consent_sessions' AND COLUMN_NAME = 'webhook_received_at');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_aa_consent_sessions` ADD COLUMN `webhook_received_at` TIMESTAMP NULL AFTER `report_subtype`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_aa_consent_sessions' AND COLUMN_NAME = 'report_fetched_at');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_aa_consent_sessions` ADD COLUMN `report_fetched_at` TIMESTAMP NULL AFTER `webhook_received_at`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @idx = (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_aa_consent_sessions' AND INDEX_NAME = 'uq_aa_provider_request');
SET @sql = IF(@idx = 0, 'ALTER TABLE `tbl_aa_consent_sessions` ADD UNIQUE KEY `uq_aa_provider_request` (`provider_request_id`)', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

CREATE TABLE IF NOT EXISTS `tbl_digitap_webhook_events` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `provider_request_id` VARCHAR(128) NOT NULL,
  `provider_txn_id` VARCHAR(128) NULL,
  `callback_type` VARCHAR(64) NOT NULL,
  `payload_hash` VARCHAR(64) NOT NULL,
  `loan_application_id` INT UNSIGNED NULL,
  `processed_status` VARCHAR(32) NOT NULL DEFAULT 'received',
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_digitap_webhook_event` (`provider_request_id`, `provider_txn_id`, `callback_type`, `payload_hash`),
  KEY `idx_digitap_webhook_app` (`loan_application_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_bank_statements' AND COLUMN_NAME = 'aa_consent_id');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_bank_statements` ADD COLUMN `aa_consent_id` VARCHAR(128) NULL AFTER `loan_application_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
