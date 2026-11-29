-- Migration: 128_collection_punch_extended.sql
-- Extended collection punch fields for unified record collection

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_collection_punches' AND COLUMN_NAME = 'collected_amount');
SET @sql = IF(@col = 0,
  "ALTER TABLE `tbl_collection_punches`
     ADD COLUMN `collected_amount` DECIMAL(12,2) NULL AFTER `reference_amount`,
     ADD COLUMN `collection_type` ENUM('full_payment','part_payment','settlement') NOT NULL DEFAULT 'full_payment' AFTER `collection_date`,
     ADD COLUMN `proof_url` VARCHAR(512) NULL AFTER `payment_mode`,
     ADD COLUMN `settlement_request_id` INT NULL AFTER `proof_url`,
     ADD COLUMN `remarks` VARCHAR(512) NULL AFTER `settlement_request_id`",
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

UPDATE `tbl_collection_punches`
SET `collected_amount` = `reference_amount`
WHERE `collected_amount` IS NULL;

SET @col2 = (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_collection_punches' AND COLUMN_NAME = 'collected_amount' AND IS_NULLABLE = 'YES');
SET @sql2 = IF(@col2 > 0,
  'ALTER TABLE `tbl_collection_punches` MODIFY COLUMN `collected_amount` DECIMAL(12,2) NOT NULL',
  'SELECT 1');
PREPARE stmt2 FROM @sql2;
EXECUTE stmt2;
DEALLOCATE PREPARE stmt2;

SET @idx = (SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_collection_punches' AND INDEX_NAME = 'idx_cp_settlement');
SET @sql3 = IF(@idx = 0,
  'ALTER TABLE `tbl_collection_punches` ADD KEY `idx_cp_settlement` (`settlement_request_id`)',
  'SELECT 1');
PREPARE stmt3 FROM @sql3;
EXECUTE stmt3;
DEALLOCATE PREPARE stmt3;
