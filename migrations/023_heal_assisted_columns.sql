-- Migration: Heal Assisted Mode and Telecaller Performance Columns (MariaDB 10.2+ Compatible)
-- Description: Robustly adds missing columns and indices if they don't already exist.

-- 1. Update tbl_loan_applications
ALTER TABLE `tbl_loan_applications` ADD COLUMN `application_type` VARCHAR(50) DEFAULT 'direct' AFTER `application_status`;
ALTER TABLE `tbl_loan_applications` ADD COLUMN `submitted_by` INT(10) UNSIGNED DEFAULT NULL AFTER `application_type`;
ALTER TABLE `tbl_loan_applications` ADD COLUMN `assisted_token` VARCHAR(255) DEFAULT NULL AFTER `submitted_by`;

-- 2. Update tbl_admins
ALTER TABLE `tbl_admins` ADD COLUMN `performance_score` DECIMAL(3,2) DEFAULT 1.00 AFTER `role_id`;

-- 3. Add Indices
CREATE INDEX IF NOT EXISTS `idx_assisted_token` ON `tbl_loan_applications` (`assisted_token`);
CREATE INDEX IF NOT EXISTS `idx_application_type` ON `tbl_loan_applications` (`application_type`);
CREATE INDEX IF NOT EXISTS `idx_assigned_to_status` ON `tbl_loan_applications` (`assigned_to`, `application_status`);
