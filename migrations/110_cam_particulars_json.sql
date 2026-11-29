-- 110: CAM structured particulars JSON (two-column CM worksheet)

SET @col_exists := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_application_cam'
    AND COLUMN_NAME = 'particulars_json'
);
SET @sql := IF(
  @col_exists = 0,
  'ALTER TABLE `tbl_application_cam` ADD COLUMN `particulars_json` JSON NULL COMMENT ''Structured CAM field map'' AFTER `decision_summary`',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
