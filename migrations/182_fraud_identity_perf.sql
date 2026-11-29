-- 182: Fraud / identity performance — idempotent observations + lookup indexes
-- Supports batch peer matching at 100k+ observation scale.

-- Deduplicate observations before unique key (keep lowest id per natural key)
DELETE o1 FROM `tbl_identity_observations` o1
INNER JOIN `tbl_identity_observations` o2
  ON o1.user_id = o2.user_id
 AND o1.id_type = o2.id_type
 AND o1.fingerprint = o2.fingerprint
 AND COALESCE(o1.loan_application_id, 0) = COALESCE(o2.loan_application_id, 0)
 AND o1.id > o2.id;

-- Generated sentinel so NULL loan_application_id participates in UNIQUE
SET @col_exists := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_identity_observations'
    AND COLUMN_NAME = 'loan_application_id_key'
);
SET @sql := IF(
  @col_exists = 0,
  'ALTER TABLE `tbl_identity_observations`
     ADD COLUMN `loan_application_id_key` INT UNSIGNED
       GENERATED ALWAYS AS (COALESCE(`loan_application_id`, 0)) STORED
       AFTER `loan_application_id`',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- Idempotent observation registration
SET @uk_exists := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_identity_observations'
    AND INDEX_NAME = 'uk_obs_user_type_fp_app'
);
SET @sql := IF(
  @uk_exists = 0,
  'ALTER TABLE `tbl_identity_observations`
     ADD UNIQUE KEY `uk_obs_user_type_fp_app` (`user_id`, `id_type`, `fingerprint`, `loan_application_id_key`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- Covering-friendly peer lookup index
SET @idx_exists := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_identity_observations'
    AND INDEX_NAME = 'idx_obs_fp_type_user_app'
);
SET @sql := IF(
  @idx_exists = 0,
  'ALTER TABLE `tbl_identity_observations`
     ADD KEY `idx_obs_fp_type_user_app` (`id_type`, `fingerprint`, `user_id`, `loan_application_id`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- Bank fallback composite (when fingerprint not yet backfilled)
-- account_number is varchar(30) in production — do NOT use a prefix longer than the column
SET @idx_exists := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_disbursal_bank_details'
    AND INDEX_NAME = 'idx_dbd_acct_ifsc'
);
SET @sql := IF(
  @idx_exists = 0,
  'ALTER TABLE `tbl_disbursal_bank_details`
     ADD KEY `idx_dbd_acct_ifsc` (`account_number`, `ifsc_code`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- Device / IP cluster counts on loan applications (varchar(255) columns — full key is fine)
SET @idx_exists := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_loan_applications'
    AND INDEX_NAME = 'idx_la_device_created'
);
SET @sql := IF(
  @idx_exists = 0,
  'ALTER TABLE `tbl_loan_applications`
     ADD KEY `idx_la_device_created` (`device_id`, `created_at`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @idx_exists := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_loan_applications'
    AND INDEX_NAME = 'idx_la_ip_created'
);
SET @sql := IF(
  @idx_exists = 0,
  'ALTER TABLE `tbl_loan_applications`
     ADD KEY `idx_la_ip_created` (`ip_address`, `created_at`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
