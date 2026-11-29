-- Migration: Reconcile Loan Applications for Assisted Mode
-- Description: Adds missing submitted_by and assisted_token columns to tbl_loan_applications.

-- 1. Add submitted_by column (tracks which admin/user submitted the application in assisted mode)
ALTER TABLE `tbl_loan_applications` 
ADD COLUMN `submitted_by` INT(10) UNSIGNED DEFAULT NULL AFTER `internal_status`;

-- 2. Add assisted_token column (used for session tracking in assisted mode)
ALTER TABLE `tbl_loan_applications` 
ADD COLUMN `assisted_token` VARCHAR(255) DEFAULT NULL AFTER `submitted_by`;

-- 3. Add foreign key for submitted_by
ALTER TABLE `tbl_loan_applications` 
ADD CONSTRAINT `fk_loan_submitted_by` FOREIGN KEY IF NOT EXISTS (`submitted_by`) REFERENCES `tbl_admins` (`id`) ON DELETE SET NULL;

-- 4. Add index for assisted_token
CREATE INDEX IF NOT EXISTS `idx_assisted_token` ON `tbl_loan_applications` (`assisted_token`);
