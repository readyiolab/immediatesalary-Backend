-- eNACH Collection Center: settings, alerts, presentment initiator metadata.

CREATE TABLE IF NOT EXISTS `tbl_enach_collection_settings` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `setting_key` VARCHAR(64) NOT NULL DEFAULT 'default',
  `collection_mode` ENUM('automatic', 'manual', 'hybrid') NOT NULL DEFAULT 'hybrid',
  `auto_enabled` TINYINT(1) NOT NULL DEFAULT 1,
  `manual_enabled` TINYINT(1) NOT NULL DEFAULT 1,
  `cutoff_morning` CHAR(5) NOT NULL DEFAULT '07:00',
  `cutoff_evening` CHAR(5) NOT NULL DEFAULT '20:00',
  `advance_window_working_days` INT UNSIGNED NOT NULL DEFAULT 2,
  `max_presentation_amount` DECIMAL(12,2) DEFAULT NULL,
  `updated_by` INT UNSIGNED DEFAULT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_enach_collection_settings_key` (`setting_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO `tbl_enach_collection_settings` (
  `setting_key`, `collection_mode`, `auto_enabled`, `manual_enabled`,
  `cutoff_morning`, `cutoff_evening`, `advance_window_working_days`
)
SELECT 'default', 'hybrid', 1, 1, '07:00', '20:00', 2
FROM DUAL
WHERE NOT EXISTS (
  SELECT 1 FROM `tbl_enach_collection_settings` WHERE `setting_key` = 'default'
);

CREATE TABLE IF NOT EXISTS `tbl_enach_collection_alerts` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `repayment_id` INT UNSIGNED NOT NULL,
  `loan_application_id` INT UNSIGNED NOT NULL,
  `alert_type` ENUM(
    'duplicate_payment_risk',
    'over_collection',
    'cancel_unavailable',
    'partial_net_debit'
  ) NOT NULL,
  `status` ENUM('open', 'acknowledged', 'resolved') NOT NULL DEFAULT 'open',
  `amount` DECIMAL(12,2) DEFAULT NULL,
  `notes` TEXT DEFAULT NULL,
  `ledger_adjustment_id` VARCHAR(100) DEFAULT NULL,
  `created_by` INT UNSIGNED DEFAULT NULL,
  `acknowledged_by` INT UNSIGNED DEFAULT NULL,
  `acknowledged_at` DATETIME DEFAULT NULL,
  `resolved_by` INT UNSIGNED DEFAULT NULL,
  `resolved_at` DATETIME DEFAULT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_enach_alerts_status_type` (`status`, `alert_type`),
  KEY `idx_enach_alerts_repayment` (`repayment_id`),
  KEY `idx_enach_alerts_loan` (`loan_application_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @col = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_payment_transactions'
    AND COLUMN_NAME = 'initiated_by'
);
SET @sql = IF(
  @col = 0,
  'ALTER TABLE `tbl_payment_transactions` ADD COLUMN `initiated_by` VARCHAR(64) DEFAULT NULL AFTER `status`',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_payment_transactions'
    AND COLUMN_NAME = 'initiation_mode'
);
SET @sql = IF(
  @col = 0,
  'ALTER TABLE `tbl_payment_transactions` ADD COLUMN `initiation_mode` ENUM(''automatic'',''manual'') DEFAULT NULL AFTER `initiated_by`',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_payment_transactions'
    AND COLUMN_NAME = 'presentment_lifecycle'
);
SET @sql = IF(
  @col = 0,
  'ALTER TABLE `tbl_payment_transactions` ADD COLUMN `presentment_lifecycle` VARCHAR(40) DEFAULT NULL AFTER `initiation_mode`',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
