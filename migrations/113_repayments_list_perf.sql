-- 113: Repayments list / search performance indexes

-- Tab filter (status) + default ORDER BY created_at DESC
SET @idx := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_repayments'
    AND INDEX_NAME = 'idx_rep_status_created'
);
SET @sql := IF(
  @idx = 0,
  'ALTER TABLE `tbl_repayments` ADD INDEX `idx_rep_status_created` (`status`, `created_at`, `id`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- UTR search / uniqueness helpers
SET @idx := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_repayments'
    AND INDEX_NAME = 'idx_rep_utr_number'
);
SET @sql := IF(
  @idx = 0,
  'ALTER TABLE `tbl_repayments` ADD INDEX `idx_rep_utr_number` (`utr_number`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
