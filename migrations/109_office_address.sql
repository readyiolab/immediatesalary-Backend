-- 109: Office address on customer profile (separate from permanent/current)

SET @col_exists := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_user_profiles'
    AND COLUMN_NAME = 'office_address'
);
SET @sql := IF(
  @col_exists = 0,
  'ALTER TABLE `tbl_user_profiles` ADD COLUMN `office_address` TEXT NULL COMMENT ''Employment/business office address'' AFTER `current_address`',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
