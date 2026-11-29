-- Migration 087: Credit feature vector persistence + ML labels
-- Splitter-safe (no DELIMITER). Idempotent ADD COLUMN via information_schema.

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_bre_credit_runs' AND COLUMN_NAME = 'features_snapshot');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_bre_credit_runs` ADD COLUMN `features_snapshot` LONGTEXT NULL COMMENT ''JSON of 504-feature vector at decision time'' AFTER `suggested_terms`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_bre_credit_runs' AND COLUMN_NAME = 'feature_availability');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_bre_credit_runs` ADD COLUMN `feature_availability` LONGTEXT NULL COMMENT ''JSON map feature -> mapped|derived|unavailable'' AFTER `features_snapshot`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_bre_credit_runs' AND COLUMN_NAME = 'feature_schema_version');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_bre_credit_runs` ADD COLUMN `feature_schema_version` VARCHAR(16) NULL AFTER `feature_availability`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_bre_credit_runs' AND COLUMN_NAME = 'override_action');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_bre_credit_runs` ADD COLUMN `override_action` VARCHAR(32) NULL COMMENT ''AUTO_DECLINE|MANUAL_REVIEW|PASS|null'' AFTER `feature_schema_version`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_bre_credit_runs' AND COLUMN_NAME = 'override_reasons');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_bre_credit_runs` ADD COLUMN `override_reasons` TEXT NULL AFTER `override_action`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

CREATE TABLE IF NOT EXISTS `tbl_credit_ml_labels` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `loan_application_id` INT UNSIGNED NOT NULL,
  `label` TINYINT(1) NOT NULL COMMENT '1 = defaulted 90+ DPD within label window, 0 = paid',
  `max_dpd` INT DEFAULT NULL,
  `observed_at` DATE DEFAULT NULL,
  `label_window_months` INT NOT NULL DEFAULT 12,
  `source` VARCHAR(64) DEFAULT 'manual',
  `notes` TEXT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_credit_ml_label_app` (`loan_application_id`),
  KEY `idx_credit_ml_label` (`label`),
  CONSTRAINT `fk_credit_ml_label_application`
    FOREIGN KEY (`loan_application_id`) REFERENCES `tbl_loan_applications` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
