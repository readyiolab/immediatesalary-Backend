-- 181: Identity observations + fingerprints for scalable duplicate / fraud matching
-- Supports matching across ALL historical applications (including rejected).

CREATE TABLE IF NOT EXISTS `tbl_identity_fingerprints` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `id_type` VARCHAR(32) NOT NULL COMMENT 'pan|mobile|email|bank|aadhaar|uan|reference_mobile',
  `fingerprint` CHAR(64) NOT NULL,
  `display_hint` VARCHAR(64) DEFAULT NULL COMMENT 'masked last-4 / PAN last-4 for UI',
  `first_seen_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `last_seen_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `observation_count` INT UNSIGNED NOT NULL DEFAULT 1,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_id_type_fp` (`id_type`, `fingerprint`),
  KEY `idx_fp_lookup` (`fingerprint`),
  KEY `idx_fp_type` (`id_type`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `tbl_identity_observations` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `user_id` INT UNSIGNED NOT NULL,
  `loan_application_id` INT UNSIGNED DEFAULT NULL,
  `id_type` VARCHAR(32) NOT NULL,
  `fingerprint` CHAR(64) NOT NULL,
  `raw_value_masked` VARCHAR(128) DEFAULT NULL,
  `source` VARCHAR(40) NOT NULL DEFAULT 'application'
    COMMENT 'application|aadhaar|pan_verify|bureau|uan|reference|bank',
  `observed_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_obs_fp_type` (`id_type`, `fingerprint`),
  KEY `idx_obs_user` (`user_id`),
  KEY `idx_obs_app` (`loan_application_id`),
  KEY `idx_obs_fp` (`fingerprint`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Review disposition labels on fraud assessments (CM workflow)
SET @col_exists := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_fraud_assessments'
    AND COLUMN_NAME = 'review_disposition'
);
SET @sql := IF(
  @col_exists = 0,
  'ALTER TABLE `tbl_fraud_assessments` ADD COLUMN `review_disposition` VARCHAR(40) DEFAULT NULL COMMENT ''confirmed_fraud|suspected_fraud|false_positive|verified_legitimate|further_investigation'' AFTER `verification_status`',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
