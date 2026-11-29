-- 111: Record who assigned e-sign and who initiated e-mandate

SET @col := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_esign_documents'
    AND COLUMN_NAME = 'initiated_by_admin_id'
);
SET @sql := IF(
  @col = 0,
  'ALTER TABLE `tbl_esign_documents` ADD COLUMN `initiated_by_admin_id` INT NULL AFTER `signed_at`',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_mandate_registrations'
    AND COLUMN_NAME = 'initiated_by_admin_id'
);
SET @sql := IF(
  @col = 0,
  'ALTER TABLE `tbl_mandate_registrations` ADD COLUMN `initiated_by_admin_id` INT NULL AFTER `status`',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
