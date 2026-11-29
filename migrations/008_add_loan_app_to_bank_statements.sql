-- Migration: Add loan_application_id to tbl_bank_statements
-- This column is required for the document upload logic to link statements to loan applications.

ALTER TABLE `tbl_bank_statements`
ADD COLUMN `loan_application_id` int(10) unsigned DEFAULT NULL AFTER `user_id`,
ADD KEY `idx_bank_statements_loan_app` (`loan_application_id`),
ADD CONSTRAINT `fk_bank_statements_loan_app` FOREIGN KEY (`loan_application_id`) REFERENCES `tbl_loan_applications` (`id`) ON DELETE SET NULL;
