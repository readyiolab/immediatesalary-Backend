-- Add detailed remark and manual verification tracking to bank details
ALTER TABLE `tbl_disbursal_bank_details`
ADD COLUMN `penny_drop_remark` VARCHAR(255) DEFAULT NULL AFTER `penny_drop_status`,
ADD COLUMN `is_manual_verified` TINYINT(1) DEFAULT 0 AFTER `is_verified`,
ADD COLUMN `verified_by` INT(10) UNSIGNED DEFAULT NULL AFTER `is_manual_verified`,
ADD COLUMN `manual_remarks` TEXT DEFAULT NULL AFTER `verified_by`;

-- Add foreign key for verified_by if tbl_admins exists
-- Note: Using index first for safety
ALTER TABLE `tbl_disbursal_bank_details`
ADD INDEX `idx_verified_by` (`verified_by`);
