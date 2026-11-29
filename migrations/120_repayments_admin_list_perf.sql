-- 120: Admin repayments list — covering index for status=all / created_at sort
-- Complements 113_repayments_list_perf (idx_rep_status_created).

SET @idx := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_repayments'
    AND INDEX_NAME = 'idx_rep_created_id'
);
SET @sql := IF(
  @idx = 0,
  'ALTER TABLE `tbl_repayments` ADD INDEX `idx_rep_created_id` (`created_at`, `id`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
