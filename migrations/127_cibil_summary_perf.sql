-- 127: CIBIL tab open perf — precomputed tradelines + bureau lookup index

SET @col := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_cibil_reports'
    AND COLUMN_NAME = 'tradelines_json'
);
SET @sql := IF(
  @col = 0,
  'ALTER TABLE `tbl_cibil_reports` ADD COLUMN `tradelines_json` JSON NULL COMMENT ''Slim tradelines for admin CIBIL tab (no raw_report_json parse on read)'' AFTER `raw_report_json`',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @idx := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_cibil_reports'
    AND INDEX_NAME = 'idx_cibil_user_app_code'
);
SET @sql := IF(
  @idx = 0,
  'ALTER TABLE `tbl_cibil_reports` ADD INDEX `idx_cibil_user_app_code` (`user_id`, `loan_application_id`, `provider_result_code`, `id`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
