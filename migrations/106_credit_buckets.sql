-- Credit bucket management per Credit Manager + allocation audit

SET @col_exists := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_loan_applications'
    AND COLUMN_NAME = 'credit_bucket'
);
SET @sql := IF(
  @col_exists = 0,
  'ALTER TABLE `tbl_loan_applications` ADD COLUMN `credit_bucket` VARCHAR(20) DEFAULT NULL AFTER `credit_assigned_at`',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

CREATE TABLE IF NOT EXISTS `tbl_credit_manager_buckets` (
  `admin_id` INT UNSIGNED NOT NULL,
  `bucket_fresh` TINYINT(1) NOT NULL DEFAULT 0,
  `bucket_repeat` TINYINT(1) NOT NULL DEFAULT 0,
  `bucket_sanctional` TINYINT(1) NOT NULL DEFAULT 0,
  `updated_by` INT UNSIGNED DEFAULT NULL,
  `updated_at` DATETIME DEFAULT NULL,
  PRIMARY KEY (`admin_id`),
  CONSTRAINT `fk_cmb_admin` FOREIGN KEY (`admin_id`) REFERENCES `tbl_admins` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `tbl_credit_allocation_history` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `loan_application_id` INT NOT NULL,
  `lead_id` VARCHAR(32) DEFAULT NULL,
  `bucket_code` VARCHAR(20) NOT NULL,
  `previous_admin_id` INT UNSIGNED DEFAULT NULL,
  `new_admin_id` INT UNSIGNED NOT NULL,
  `assigned_by` INT UNSIGNED DEFAULT NULL,
  `reason` VARCHAR(512) DEFAULT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_cah_loan_created` (`loan_application_id`, `created_at`),
  KEY `idx_cah_bucket_created` (`bucket_code`, `created_at`),
  KEY `idx_cah_new_admin` (`new_admin_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @idx_exists := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_loan_applications'
    AND INDEX_NAME = 'idx_la_credit_bucket_assign'
);
SET @sql := IF(
  @idx_exists = 0,
  'ALTER TABLE `tbl_loan_applications` ADD INDEX `idx_la_credit_bucket_assign` (`credit_bucket`, `credit_assigned_to`, `application_status`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
