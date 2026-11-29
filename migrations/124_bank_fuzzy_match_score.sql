-- Migration 124: penny-drop name match score for Digitap bank verify
-- Idempotent ADD COLUMN fuzzy_match_score on tbl_disbursal_bank_details

SET @col = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_disbursal_bank_details'
    AND COLUMN_NAME = 'fuzzy_match_score'
);
SET @sql = IF(
  @col = 0,
  'ALTER TABLE `tbl_disbursal_bank_details` ADD COLUMN `fuzzy_match_score` DECIMAL(5,2) DEFAULT NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
