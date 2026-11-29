-- Migration: Add locked_by and locked_at to tbl_loan_applications
-- Required for concurrent admin review feature.

ALTER TABLE `tbl_loan_applications`
ADD COLUMN `locked_by` int UNSIGNED DEFAULT NULL,
ADD COLUMN `locked_at` datetime DEFAULT NULL,
ADD KEY `idx_locked_by` (`locked_by`),
ADD CONSTRAINT `fk_loan_locked_by` FOREIGN KEY (`locked_by`) REFERENCES `tbl_admins` (`id`) ON DELETE SET NULL;
