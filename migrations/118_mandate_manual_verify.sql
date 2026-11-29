-- 118: Manual e-mandate verification flags (ops bypass until Digitap verification is live)
-- Mirrors bank is_manual_verified / verified_by pattern on tbl_disbursal_bank_details.

SET @col = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_mandate_registrations'
    AND COLUMN_NAME = 'is_manual_verified'
);
SET @sql = IF(
  @col = 0,
  'ALTER TABLE `tbl_mandate_registrations` ADD COLUMN `is_manual_verified` TINYINT(1) NOT NULL DEFAULT 0 AFTER `status`',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_mandate_registrations'
    AND COLUMN_NAME = 'verified_by'
);
SET @sql = IF(
  @col = 0,
  'ALTER TABLE `tbl_mandate_registrations` ADD COLUMN `verified_by` INT(10) UNSIGNED DEFAULT NULL AFTER `is_manual_verified`',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @idx = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_mandate_registrations'
    AND INDEX_NAME = 'idx_mandate_verified_by'
);
SET @sql = IF(
  @idx = 0,
  'ALTER TABLE `tbl_mandate_registrations` ADD INDEX `idx_mandate_verified_by` (`verified_by`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
