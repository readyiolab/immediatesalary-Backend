-- Path: migrations/015_bre_evaluation_schema_sync.sql
ALTER TABLE `tbl_bre_evaluations` ADD COLUMN `policy_id` INT NULL AFTER `loan_application_id`;
ALTER TABLE `tbl_bre_evaluations` ADD COLUMN `manual_review_reason` TEXT NULL AFTER `requires_manual_review`;
