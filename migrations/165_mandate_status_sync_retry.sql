-- Persist the retry schedule for Easebuzz mandate status reconciliation.
SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_mandate_registrations' AND COLUMN_NAME = 'status_sync_attempts');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_mandate_registrations` ADD COLUMN `status_sync_attempts` int unsigned NOT NULL DEFAULT 0 AFTER `status`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_mandate_registrations' AND COLUMN_NAME = 'last_status_sync_at');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_mandate_registrations` ADD COLUMN `last_status_sync_at` datetime DEFAULT NULL AFTER `status_sync_attempts`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_mandate_registrations' AND COLUMN_NAME = 'next_status_sync_at');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_mandate_registrations` ADD COLUMN `next_status_sync_at` datetime DEFAULT NULL AFTER `last_status_sync_at`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_mandate_registrations' AND COLUMN_NAME = 'last_status_sync_error');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_mandate_registrations` ADD COLUMN `last_status_sync_error` varchar(1000) DEFAULT NULL AFTER `next_status_sync_at`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @idx = (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_mandate_registrations' AND INDEX_NAME = 'idx_mandate_sync_retry');
SET @sql = IF(@idx = 0, 'ALTER TABLE `tbl_mandate_registrations` ADD INDEX `idx_mandate_sync_retry` (`provider`, `status`, `next_status_sync_at`)', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
