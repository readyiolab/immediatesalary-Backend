-- Final Schema Reconciliation Migration
-- Covers Missing Performance columns, Manual Bank Verification, and Enum alignment

-- 1. tbl_admins: Add missing tracking and performance columns
ALTER TABLE `tbl_admins`
ADD COLUMN `performance_score` DECIMAL(3,2) DEFAULT 1.00 AFTER `role_id`,
ADD COLUMN `daily_target` INT DEFAULT 10 AFTER `performance_score`,
ADD COLUMN `assigned_statuses` LONGTEXT DEFAULT NULL AFTER `daily_target`;

-- Update role enum to be inclusive of all operational needs
ALTER TABLE `tbl_admins` 
MODIFY COLUMN `role` ENUM(
    'admin', 
    'super_admin', 
    'viewer', 
    'telecaller', 
    'credit_manager', 
    'underwriter', 
    'operations_manager', 
    'operations', 
    'collection_manager'
) DEFAULT 'telecaller';


-- 2. tbl_disbursal_bank_details: Redundancy check for manual verification fields
ALTER TABLE `tbl_disbursal_bank_details`
ADD COLUMN `penny_drop_remark` VARCHAR(255) DEFAULT NULL AFTER `penny_drop_status`,
ADD COLUMN `is_manual_verified` TINYINT(1) DEFAULT 0 AFTER `is_verified`,
ADD COLUMN `verified_by` INT(10) UNSIGNED DEFAULT NULL AFTER `is_manual_verified`,
ADD COLUMN `manual_remarks` TEXT DEFAULT NULL AFTER `verified_by`;


-- 3. tbl_loan_applications: Ensure assigned_to indexing
ALTER TABLE `tbl_loan_applications`
ADD INDEX IF NOT EXISTS `idx_assigned_to` (`assigned_to`);

-- Final status sync for super admins
UPDATE `tbl_admins` SET `role` = 'super_admin' WHERE `role_id` = 1;
