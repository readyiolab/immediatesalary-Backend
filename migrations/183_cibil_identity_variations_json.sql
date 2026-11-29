-- 183: Slim identity variations for Fraud tab — avoid selecting/parsing raw_report_json

SET @col := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_cibil_reports'
    AND COLUMN_NAME = 'identity_variations_json'
);
SET @sql := IF(
  @col = 0,
  'ALTER TABLE `tbl_cibil_reports` ADD COLUMN `identity_variations_json` JSON NULL COMMENT ''Slim CRIF identity/demog variations for Fraud (no raw_report_json on read)'' AFTER `tradelines_json`',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
