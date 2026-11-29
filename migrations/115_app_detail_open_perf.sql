-- 115: Application detail open — latest-row lookup indexes

-- Selfie latest by user (bootstrap JOIN MAX(id))
SET @idx := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_selfie_uploads'
    AND INDEX_NAME = 'idx_selfie_user_id_desc'
);
SET @sql := IF(
  @idx = 0,
  'ALTER TABLE `tbl_selfie_uploads` ADD INDEX `idx_selfie_user_id_desc` (`user_id`, `id`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- Latest BRE credit run for application (ORDER BY id DESC LIMIT 1)
SET @idx := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_bre_credit_runs'
    AND INDEX_NAME = 'idx_bre_runs_app_id'
);
SET @sql := IF(
  @idx = 0,
  'ALTER TABLE `tbl_bre_credit_runs` ADD INDEX `idx_bre_runs_app_id` (`loan_application_id`, `id`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
