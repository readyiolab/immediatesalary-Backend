-- 145: masked identity details sent to Digitap CRIF, plus every attempt made on a 102
-- "no record" result, so staff can compare them with the bureau file.

SET @col_exists := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_cibil_reports'
    AND COLUMN_NAME = 'request_snapshot_json'
);
SET @sql := IF(
  @col_exists = 0,
  'ALTER TABLE `tbl_cibil_reports` ADD COLUMN `request_snapshot_json` JSON NULL COMMENT ''Masked CRIF request + retry attempts''',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
