-- Enterprise collection: backdated payment policy, elevated approval flags,
-- collector targets, customer risk.
-- Note: avoid semicolons inside string literals — migrate.js splits on ';'.

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_collection_punches'
    AND COLUMN_NAME = 'requires_elevated_approval'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `tbl_collection_punches` ADD COLUMN `requires_elevated_approval` TINYINT(1) NOT NULL DEFAULT 0 AFTER `remarks`',
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col2 := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_collection_punches'
    AND COLUMN_NAME = 'backdate_days'
);
SET @sql := IF(@col2 = 0,
  'ALTER TABLE `tbl_collection_punches` ADD COLUMN `backdate_days` INT NULL AFTER `requires_elevated_approval`',
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @idx := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_collection_punches'
    AND INDEX_NAME = 'idx_cp_loan_ref_status'
);
SET @sql := IF(@idx = 0,
  'ALTER TABLE `tbl_collection_punches` ADD KEY `idx_cp_loan_ref_status` (`loan_application_id`, `reference_no`, `status`)',
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @idx2 := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_part_payments'
    AND INDEX_NAME = 'idx_pp_loan_ref_status'
);
SET @sql := IF(@idx2 = 0,
  'ALTER TABLE `tbl_part_payments` ADD KEY `idx_pp_loan_ref_status` (`loan_application_id`, `reference_no`, `status`)',
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

INSERT INTO `tbl_settings` (`setting_key`, `setting_value`, `setting_type`, `setting_group`, `description`, `is_public`)
VALUES
  ('collection.soft_backdate_days', '30', 'number', 'collection', 'Soft backdate window in days for warnings', 0),
  ('collection.hard_backdate_days', '365', 'number', 'collection', 'Hard max backdate window in days', 0),
  ('collection.manager_approve_max_amount', '500000', 'number', 'collection', 'Max amount a collection manager may approve', 0),
  ('collection.manager_approve_max_backdate_days', '30', 'number', 'collection', 'Max backdate days a collection manager may approve', 0)
ON DUPLICATE KEY UPDATE
  `description` = VALUES(`description`);

CREATE TABLE IF NOT EXISTS `tbl_collection_targets` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `admin_id` INT UNSIGNED NOT NULL,
  `period_type` ENUM('daily','weekly','monthly') NOT NULL,
  `period_start` DATE NOT NULL,
  `period_end` DATE NOT NULL,
  `target_amount` DECIMAL(14,2) NOT NULL DEFAULT 0,
  `target_visits` INT NOT NULL DEFAULT 0,
  `created_by` INT UNSIGNED NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_target_admin_period` (`admin_id`, `period_type`, `period_start`),
  KEY `idx_target_period` (`period_type`, `period_start`, `period_end`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `tbl_collection_customer_risk` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `loan_application_id` INT UNSIGNED NOT NULL,
  `user_id` INT UNSIGNED NULL,
  `risk_band` ENUM('low','medium','high','critical') NOT NULL DEFAULT 'low',
  `score` INT NOT NULL DEFAULT 0,
  `reasons_json` JSON NULL,
  `overdue_days` INT NOT NULL DEFAULT 0,
  `missed_ptp_count` INT NOT NULL DEFAULT 0,
  `late_payment_count` INT NOT NULL DEFAULT 0,
  `computed_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_risk_loan` (`loan_application_id`),
  KEY `idx_risk_band` (`risk_band`, `score`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
