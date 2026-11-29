-- 114: Access & Role Management staff list performance

SET @idx := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_admins'
    AND INDEX_NAME = 'idx_admins_created_at'
);
SET @sql := IF(
  @idx = 0,
  'ALTER TABLE `tbl_admins` ADD INDEX `idx_admins_created_at` (`created_at`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
