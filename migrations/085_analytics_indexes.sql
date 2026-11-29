-- Migration 085: Composite indexes for analytics / portfolio health queries

SET @idx = (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_application_status_history' AND INDEX_NAME = 'idx_ash_app_created');
SET @sql = IF(@idx = 0, 'ALTER TABLE `tbl_application_status_history` ADD INDEX `idx_ash_app_created` (`application_id`, `created_at`)', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @idx = (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_ledger_entries' AND INDEX_NAME = 'idx_ledger_acct_type_created');
SET @sql = IF(@idx = 0, 'ALTER TABLE `tbl_ledger_entries` ADD INDEX `idx_ledger_acct_type_created` (`account_name`, `entry_type`, `created_at`)', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @idx = (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_user_profiles' AND INDEX_NAME = 'idx_up_state');
SET @sql = IF(@idx = 0, 'ALTER TABLE `tbl_user_profiles` ADD INDEX `idx_up_state` (`state`)', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @idx = (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_loan_applications' AND INDEX_NAME = 'idx_la_status_rejection');
SET @sql = IF(@idx = 0, 'ALTER TABLE `tbl_loan_applications` ADD INDEX `idx_la_status_rejection` (`application_status`, `rejection_reason`(100))', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
