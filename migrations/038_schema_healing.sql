-- Migration: 038_schema_healing
-- Description: Aligning database schema with service layer expectations to fix runtime errors

SET FOREIGN_KEY_CHECKS=0;

-- 1. Fix KYC Type Truncation
-- Error: Data truncated for column 'kyc_type' at row 1
ALTER TABLE `tbl_ekyc_verifications` 
MODIFY COLUMN `kyc_type` ENUM('digilocker','aadhaar_otp','manual','digio') DEFAULT 'digilocker',
MODIFY COLUMN `verification_status` ENUM('pending','verified','failed','expired','initiated') DEFAULT 'pending';

-- 2. Add verified_at to video declarations
-- Error: Unknown column 'verified_at' in 'field list'
ALTER TABLE `tbl_video_declarations` 
ADD COLUMN `verified_at` DATETIME DEFAULT NULL AFTER `reviewed_at`;

-- 3. Add manual verification columns to disbursal bank details
-- Error: Unknown column 'is_manual_verified' in 'field list'
ALTER TABLE `tbl_disbursal_bank_details` 
ADD COLUMN `penny_drop_remark` VARCHAR(255) DEFAULT NULL AFTER `penny_drop_ref`,
ADD COLUMN `is_manual_verified` TINYINT(1) DEFAULT 0 AFTER `is_verified`,
ADD COLUMN `verified_by` INT(10) UNSIGNED DEFAULT NULL AFTER `is_manual_verified`,
ADD COLUMN `manual_remarks` TEXT DEFAULT NULL AFTER `verified_by`;

-- 4. Create missing mandate registrations table
-- Error: Table 'beforesalary.tbl_mandate_registrations' doesn't exist
CREATE TABLE IF NOT EXISTS `tbl_mandate_registrations` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `loan_application_id` int(11) NOT NULL,
  `user_id` int(11) NOT NULL,
  `mandate_request_id` varchar(100) NOT NULL COMMENT 'DigiO Mandate Request ID',
  `mandate_type` enum('nach','upi_autopay') NOT NULL DEFAULT 'nach',
  `auth_mode` varchar(50) DEFAULT 'debit_card' COMMENT 'debit_card, net_banking, aadhaar, upi',
  `mandate_amount` decimal(12,2) NOT NULL DEFAULT 0.00 COMMENT 'Max debit amount per cycle',
  `start_date` date DEFAULT NULL,
  `end_date` date DEFAULT NULL,
  `frequency` varchar(50) DEFAULT 'AS_AND_WHEN_PRESENTED',
  `status` enum('initiated','pending','registered','failed','cancelled','completed','success') NOT NULL DEFAULT 'initiated',
  `umrn` varchar(100) DEFAULT NULL COMMENT 'Unique Mandate Reference Number (assigned after registration)',
  `reference_id` varchar(100) DEFAULT NULL COMMENT 'Internal reference (application number)',
  `failure_reason` text DEFAULT NULL,
  `digio_response` json DEFAULT NULL COMMENT 'Full DigiO API response',
  `registered_at` datetime DEFAULT NULL,
  `cancelled_at` datetime DEFAULT NULL,
  `created_at` datetime DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_mandate_app` (`loan_application_id`),
  KEY `idx_mandate_user` (`user_id`),
  KEY `idx_mandate_request_id` (`mandate_request_id`),
  KEY `idx_mandate_status` (`status`),
  KEY `idx_mandate_umrn` (`umrn`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5. Standardize e-sign documents schema
-- Error: Unknown column 'status' in 'field list'
-- Adding a generated column or alias is safer for legacy queries
ALTER TABLE `tbl_esign_documents` 
ADD COLUMN `status` VARCHAR(20) AS (`esign_status`) VIRTUAL;

-- 6. Standardize salary slips schema
-- Error: Unknown column 'document_url' in 'field list'
ALTER TABLE `tbl_salary_slips` 
ADD COLUMN `document_url` VARCHAR(500) AS (`file_url`) VIRTUAL;

SET FOREIGN_KEY_CHECKS=1;
