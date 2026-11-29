-- 193: sargable workflow counts on Easebuzz payment transactions
-- Supports daily-collection pending/failed filters: provider + status + updated_at

SET @idx_exists := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_payment_transactions'
    AND INDEX_NAME = 'idx_pt_provider_status_updated'
);
SET @sql := IF(
  @idx_exists = 0,
  'ALTER TABLE `tbl_payment_transactions` ADD INDEX `idx_pt_provider_status_updated` (`provider`, `status`, `updated_at`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
