-- Digitap AA periodic consent metadata and immutable periodic report history.
SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_aa_consent_sessions' AND COLUMN_NAME = 'consent_fetch_type');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_aa_consent_sessions` ADD COLUMN `consent_fetch_type` VARCHAR(32) NOT NULL DEFAULT ''ONETIME'' AFTER `provider_code`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_aa_consent_sessions' AND COLUMN_NAME = 'periodic_enabled');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_aa_consent_sessions` ADD COLUMN `periodic_enabled` TINYINT(1) NOT NULL DEFAULT 0 AFTER `consent_fetch_type`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_aa_consent_sessions' AND COLUMN_NAME = 'periodic_frequency_unit');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_aa_consent_sessions` ADD COLUMN `periodic_frequency_unit` VARCHAR(16) NOT NULL DEFAULT ''WEEK'' AFTER `periodic_enabled`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_aa_consent_sessions' AND COLUMN_NAME = 'periodic_frequency_value');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_aa_consent_sessions` ADD COLUMN `periodic_frequency_value` INT NOT NULL DEFAULT 1 AFTER `periodic_frequency_unit`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_aa_consent_sessions' AND COLUMN_NAME = 'periodic_next_fetch_at');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_aa_consent_sessions` ADD COLUMN `periodic_next_fetch_at` DATETIME NULL AFTER `report_fetched_at`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

CREATE TABLE IF NOT EXISTS `tbl_aa_periodic_fetches` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `main_session_id` BIGINT NOT NULL,
  `loan_application_id` INT NOT NULL,
  `main_txn_id` VARCHAR(128) NOT NULL,
  `main_request_id` VARCHAR(128) NOT NULL,
  `periodic_txn_id` VARCHAR(128) NULL,
  `active_main_session_id` BIGINT NULL,
  `status` VARCHAR(32) NOT NULL DEFAULT 'initiating',
  `provider_code` VARCHAR(64) NULL,
  `provider_message` TEXT NULL,
  `raw_status_json` LONGTEXT NULL,
  `raw_report_json` LONGTEXT NULL,
  `requested_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `completed_at` TIMESTAMP NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_aa_periodic_txn` (`periodic_txn_id`),
  UNIQUE KEY `uq_aa_periodic_active_main` (`active_main_session_id`),
  KEY `idx_aa_periodic_main_date` (`main_session_id`, `requested_at`),
  KEY `idx_aa_periodic_status` (`status`, `requested_at`),
  CONSTRAINT `fk_aa_periodic_main_session`
    FOREIGN KEY (`main_session_id`) REFERENCES `tbl_aa_consent_sessions` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
