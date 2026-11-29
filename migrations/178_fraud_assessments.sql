-- 178: Centralized fraud assessments + bank fingerprint on mandates
-- Supports fraudDetectionService decisions and mandate↔ drift checks.

CREATE TABLE IF NOT EXISTS `tbl_fraud_assessments` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `uuid` CHAR(36) NOT NULL,
  `user_id` INT UNSIGNED DEFAULT NULL,
  `loan_application_id` INT UNSIGNED DEFAULT NULL,
  `stage` VARCHAR(40) NOT NULL COMMENT 'registration|kyc|bank|document|submit|offer|pre_disbursement|manual',
  `risk_score` INT NOT NULL DEFAULT 0,
  `band` ENUM('LOW','MEDIUM','HIGH','CONFIRMED') NOT NULL DEFAULT 'LOW',
  `decision` ENUM('CONTINUE','STEP_UP','HOLD','BLOCK') NOT NULL DEFAULT 'CONTINUE',
  `reason_codes` JSON DEFAULT NULL,
  `triggered_rules` JSON DEFAULT NULL,
  `verification_status` VARCHAR(40) NOT NULL DEFAULT 'pending',
  `details` JSON DEFAULT NULL,
  `cleared_by_admin_id` INT UNSIGNED DEFAULT NULL,
  `cleared_at` DATETIME DEFAULT NULL,
  `clear_remark` VARCHAR(500) DEFAULT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_fraud_assessment_uuid` (`uuid`),
  KEY `idx_fraud_app` (`loan_application_id`),
  KEY `idx_fraud_user` (`user_id`),
  KEY `idx_fraud_band_open` (`band`, `decision`, `verification_status`),
  KEY `idx_fraud_created` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `tbl_fraud_review_actions` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `assessment_id` BIGINT UNSIGNED NOT NULL,
  `admin_id` INT UNSIGNED DEFAULT NULL,
  `action` VARCHAR(40) NOT NULL COMMENT 'hold|clear|confirm|step_up|note',
  `remark` VARCHAR(1000) DEFAULT NULL,
  `previous_band` VARCHAR(20) DEFAULT NULL,
  `new_band` VARCHAR(20) DEFAULT NULL,
  `previous_decision` VARCHAR(20) DEFAULT NULL,
  `new_decision` VARCHAR(20) DEFAULT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_fraud_review_assessment` (`assessment_id`),
  KEY `idx_fraud_review_admin` (`admin_id`),
  CONSTRAINT `fk_fraud_review_assessment`
    FOREIGN KEY (`assessment_id`) REFERENCES `tbl_fraud_assessments` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Snapshot of bank fingerprint at mandate registration (detect post-NACH bank edits)
SET @col_exists := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_mandate_registrations'
    AND COLUMN_NAME = 'bank_account_fingerprint'
);
SET @sql := IF(
  @col_exists = 0,
  'ALTER TABLE `tbl_mandate_registrations` ADD COLUMN `bank_account_fingerprint` CHAR(64) DEFAULT NULL AFTER `mandate_amount`, ADD KEY `idx_mandate_bank_fp` (`bank_account_fingerprint`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- Fingerprint on disbursal bank for linkage queries
SET @col_exists2 := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_disbursal_bank_details'
    AND COLUMN_NAME = 'account_fingerprint'
);
SET @sql2 := IF(
  @col_exists2 = 0,
  'ALTER TABLE `tbl_disbursal_bank_details` ADD COLUMN `account_fingerprint` CHAR(64) DEFAULT NULL AFTER `ifsc_code`, ADD KEY `idx_disbursal_bank_fp` (`account_fingerprint`)',
  'SELECT 1'
);
PREPARE stmt2 FROM @sql2;
EXECUTE stmt2;
DEALLOCATE PREPARE stmt2;

-- Content hash on residence proofs for cross-user collision rules
SET @col_exists3 := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_residence_proofs'
    AND COLUMN_NAME = 'content_hash'
);
SET @sql3 := IF(
  @col_exists3 = 0,
  'ALTER TABLE `tbl_residence_proofs` ADD COLUMN `content_hash` CHAR(64) DEFAULT NULL AFTER `file_format`, ADD KEY `idx_residence_content_hash` (`content_hash`)',
  'SELECT 1'
);
PREPARE stmt3 FROM @sql3;
EXECUTE stmt3;
DEALLOCATE PREPARE stmt3;
