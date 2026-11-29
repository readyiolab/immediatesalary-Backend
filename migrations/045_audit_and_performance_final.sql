-- Migration: Audit Logging & Missing Performance Indexes
-- Adds tbl_loan_status_history and missing indexes for BRE/Profile lookups.

-- 1. Detailed Loan Status History (Audit Log)
CREATE TABLE IF NOT EXISTS `tbl_loan_status_history` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `loan_application_id` INT NOT NULL,
  `previous_status` VARCHAR(50) DEFAULT NULL,
  `new_status` VARCHAR(50) NOT NULL,
  `changed_by_admin_id` INT DEFAULT NULL,
  `changed_by_user_id` INT DEFAULT NULL,
  `change_reason` TEXT,
  `metadata` LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL COMMENT 'JSON storage for previous/new values snippet',
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_lsh_loan_app` (`loan_application_id`),
  KEY `idx_lsh_admin` (`changed_by_admin_id`),
  KEY `idx_lsh_created` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- 2. Missing Performance Indexes for Profile & Application Lookups
-- These optimize the 'prepareApplicationData' in BREService
ALTER TABLE `tbl_user_profiles` ADD INDEX `idx_up_user_id` (`user_id`);
ALTER TABLE `tbl_loan_applications` 
  ADD INDEX `idx_loan_user_id` (`user_id`),
  ADD INDEX `idx_loan_status` (`application_status`);

-- 3. Index for Audit Logs lookup
ALTER TABLE `tbl_admin_activity_logs` ADD INDEX `idx_aal_created_at` (`created_at`);
ALTER TABLE `tbl_user_activity_logs` ADD INDEX `idx_ual_user_id` (`user_id`);
