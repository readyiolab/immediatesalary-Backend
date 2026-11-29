-- Approval screenshot for Closed Without Full Penalty requests
-- Safe to re-run

SET @col := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_penalty_waivers'
    AND COLUMN_NAME = 'approval_proof_url'
);
SET @sql := IF(
  @col = 0,
  'ALTER TABLE `tbl_penalty_waivers` ADD COLUMN `approval_proof_url` VARCHAR(500) DEFAULT NULL AFTER `approval_reference`',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
