-- 190: admin applications list search by alternate / reference mobile.
-- Same pattern as 149 (VIRTUAL last-10 generated columns + indexes).
-- Must run before deploying the backend that queries these columns.

-- tbl_user_profiles.alternate_mobile_last10
SET @col_exists := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_user_profiles' AND COLUMN_NAME = 'alternate_mobile_last10'
);
SET @sql := IF(
  @col_exists = 0,
  'ALTER TABLE `tbl_user_profiles` ADD COLUMN `alternate_mobile_last10` VARCHAR(10) GENERATED ALWAYS AS (RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(`alternate_mobile`, ''''), ''+'', ''''), ''-'', ''''), '' '', ''''), 10)) VIRTUAL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @idx_exists := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_user_profiles' AND INDEX_NAME = 'idx_profiles_alternate_mobile_last10'
);
SET @sql := IF(
  @idx_exists = 0,
  'ALTER TABLE `tbl_user_profiles` ADD INDEX `idx_profiles_alternate_mobile_last10` (`alternate_mobile_last10`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- tbl_reference_details.reference_mobile_last10
SET @col_exists := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_reference_details' AND COLUMN_NAME = 'reference_mobile_last10'
);
SET @sql := IF(
  @col_exists = 0,
  'ALTER TABLE `tbl_reference_details` ADD COLUMN `reference_mobile_last10` VARCHAR(10) GENERATED ALWAYS AS (RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(`reference_mobile`, ''''), ''+'', ''''), ''-'', ''''), '' '', ''''), 10)) VIRTUAL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @idx_exists := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_reference_details' AND INDEX_NAME = 'idx_ref_reference_mobile_last10'
);
SET @sql := IF(
  @idx_exists = 0,
  'ALTER TABLE `tbl_reference_details` ADD INDEX `idx_ref_reference_mobile_last10` (`reference_mobile_last10`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
