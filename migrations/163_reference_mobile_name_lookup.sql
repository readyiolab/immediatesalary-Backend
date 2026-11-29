-- Store Digitap mobile-to-name lookup on each reference. Additive and idempotent.

SET @exist := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_reference_details' AND COLUMN_NAME = 'mobile_linked_name');
SET @sqlstmt := IF(@exist = 0, 'ALTER TABLE `tbl_reference_details` ADD COLUMN `mobile_linked_name` VARCHAR(255) NULL DEFAULT NULL', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @exist := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_reference_details' AND COLUMN_NAME = 'name_match');
SET @sqlstmt := IF(@exist = 0, 'ALTER TABLE `tbl_reference_details` ADD COLUMN `name_match` TINYINT(1) NULL DEFAULT NULL', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @exist := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_reference_details' AND COLUMN_NAME = 'name_match_score');
SET @sqlstmt := IF(@exist = 0, 'ALTER TABLE `tbl_reference_details` ADD COLUMN `name_match_score` DECIMAL(6,2) NULL DEFAULT NULL', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @exist := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_reference_details' AND COLUMN_NAME = 'name_lookup_message');
SET @sqlstmt := IF(@exist = 0, 'ALTER TABLE `tbl_reference_details` ADD COLUMN `name_lookup_message` VARCHAR(255) NULL DEFAULT NULL', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @exist := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_reference_details' AND COLUMN_NAME = 'name_lookup_at');
SET @sqlstmt := IF(@exist = 0, 'ALTER TABLE `tbl_reference_details` ADD COLUMN `name_lookup_at` DATETIME NULL DEFAULT NULL', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;
