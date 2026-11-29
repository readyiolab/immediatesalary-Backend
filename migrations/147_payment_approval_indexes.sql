-- 147: header "payments to approve" bell. The customer-proof query skips EMIs that already
-- have a pending collection punch (NOT EXISTS on repayment_id + status); make that index-only.

SET @idx_exists := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_collection_punches'
    AND INDEX_NAME = 'idx_cp_repayment_status'
);
SET @sql := IF(
  @idx_exists = 0,
  'ALTER TABLE `tbl_collection_punches` ADD INDEX `idx_cp_repayment_status` (`repayment_id`, `status`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
