-- Migration 028: Schema Reconciliation
-- Resolving "Unknown column" errors by synchronizing database with service layer expectations.

-- 1. eKYC Verifications: Add digio_request_id
ALTER TABLE `tbl_ekyc_verifications` 
ADD COLUMN `digio_request_id` VARCHAR(100) DEFAULT NULL AFTER `id`;

-- 2. Residence Proofs: Add address details
ALTER TABLE `tbl_residence_proofs` 
ADD COLUMN `address_line1` VARCHAR(255) DEFAULT NULL AFTER `user_id`,
ADD COLUMN `city` VARCHAR(100) DEFAULT NULL AFTER `address_line1`,
ADD COLUMN `state` VARCHAR(100) DEFAULT NULL AFTER `city`,
ADD COLUMN `pincode` VARCHAR(10) DEFAULT NULL AFTER `state`;

-- 3. Reference Details: Add reference_relationship (to sync with code using this name)
ALTER TABLE `tbl_reference_details` 
ADD COLUMN `reference_relationship` VARCHAR(50) DEFAULT NULL AFTER `relationship`;

-- 4. Selfie Uploads: Add status column
ALTER TABLE `tbl_selfie_uploads` 
ADD COLUMN `status` VARCHAR(50) DEFAULT 'pending' AFTER `verification_status`;

-- 5. Bank Statements: Add account_number and uploaded_at
ALTER TABLE `tbl_bank_statements` ADD COLUMN `account_number` VARCHAR(100) DEFAULT NULL AFTER `account_number_masked`;
ALTER TABLE `tbl_bank_statements` ADD COLUMN `uploaded_at` DATETIME DEFAULT CURRENT_TIMESTAMP AFTER `account_number`;

UPDATE `tbl_bank_statements` SET `uploaded_at` = `created_at` WHERE `uploaded_at` IS NULL;

-- 6. Salary Slips: Add document_url
ALTER TABLE `tbl_salary_slips` 
ADD COLUMN `document_url` VARCHAR(500) DEFAULT NULL AFTER `file_url`;

-- 7. E-sign Documents: Add status
ALTER TABLE `tbl_esign_documents` 
ADD COLUMN `status` VARCHAR(50) DEFAULT 'pending' AFTER `esign_status`;

-- 8. Video Declarations: Add verified_at
ALTER TABLE `tbl_video_declarations` 
ADD COLUMN `verified_at` DATETIME DEFAULT NULL AFTER `reviewed_at`;

-- 9. Admin Activity Logs: Add action
ALTER TABLE `tbl_admin_activity_logs` 
ADD COLUMN `action` VARCHAR(255) DEFAULT NULL AFTER `action_type`;
