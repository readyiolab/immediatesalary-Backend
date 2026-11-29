-- Migration: Sync Assisted Mode and Telecaller Performance Columns
-- Description: Adds missing columns for assisted loan applications and telecaller performance tracking.

-- 1. Update tbl_loan_applications
-- We use separate ALTER TABLE statements so they execute independently if some columns already exist.
ALTER TABLE `tbl_loan_applications` ADD COLUMN `application_type` VARCHAR(50) DEFAULT 'direct' AFTER `application_status`;
ALTER TABLE `tbl_loan_applications` ADD COLUMN `submitted_by` INT(10) UNSIGNED DEFAULT NULL AFTER `application_type`;
ALTER TABLE `tbl_loan_applications` ADD COLUMN `assisted_token` VARCHAR(255) DEFAULT NULL AFTER `submitted_by`;
ALTER TABLE `tbl_loan_applications` ADD COLUMN `assigned_at` DATETIME DEFAULT NULL AFTER `assigned_to`;

-- 2. Update tbl_admins
ALTER TABLE `tbl_admins`
ADD COLUMN `performance_score` DECIMAL(3,2) DEFAULT 1.00 AFTER `role_id`;

-- 3. Add Indices
CREATE INDEX `idx_assisted_token` ON `tbl_loan_applications` (`assisted_token`);
CREATE INDEX `idx_application_type` ON `tbl_loan_applications` (`application_type`);
CREATE INDEX `idx_assigned_to_status` ON `tbl_loan_applications` (`assigned_to`, `application_status`);
