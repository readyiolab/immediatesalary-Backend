-- 149: admin applications list search/sort performance.
-- Mobile search compared RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(mobile,''),'+',''),'-',''),' ',''),10)
-- per row, which no index can serve. These VIRTUAL generated columns hold exactly that value
-- (no table rebuild) and get a secondary index, so the list search does an index lookup instead.
-- idx_la_disbursed_at serves the "latest disbursals" view (ORDER BY disbursed_at DESC).
-- Must run before deploying the backend that queries mobile_last10.

-- tbl_users.mobile_last10
SET @col_exists := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_users' AND COLUMN_NAME = 'mobile_last10'
);
SET @sql := IF(
  @col_exists = 0,
  'ALTER TABLE `tbl_users` ADD COLUMN `mobile_last10` VARCHAR(10) GENERATED ALWAYS AS (RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(`mobile`, ''''), ''+'', ''''), ''-'', ''''), '' '', ''''), 10)) VIRTUAL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @idx_exists := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_users' AND INDEX_NAME = 'idx_users_mobile_last10'
);
SET @sql := IF(
  @idx_exists = 0,
  'ALTER TABLE `tbl_users` ADD INDEX `idx_users_mobile_last10` (`mobile_last10`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- tbl_user_profiles.mobile_last10
SET @col_exists := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_user_profiles' AND COLUMN_NAME = 'mobile_last10'
);
SET @sql := IF(
  @col_exists = 0,
  'ALTER TABLE `tbl_user_profiles` ADD COLUMN `mobile_last10` VARCHAR(10) GENERATED ALWAYS AS (RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(`mobile`, ''''), ''+'', ''''), ''-'', ''''), '' '', ''''), 10)) VIRTUAL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @idx_exists := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_user_profiles' AND INDEX_NAME = 'idx_profiles_mobile_last10'
);
SET @sql := IF(
  @idx_exists = 0,
  'ALTER TABLE `tbl_user_profiles` ADD INDEX `idx_profiles_mobile_last10` (`mobile_last10`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- tbl_loan_applications (disbursed_at, id)
SET @idx_exists := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_loan_applications' AND INDEX_NAME = 'idx_la_disbursed_at'
);
SET @sql := IF(
  @idx_exists = 0,
  'ALTER TABLE `tbl_loan_applications` ADD INDEX `idx_la_disbursed_at` (`disbursed_at`, `id`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
