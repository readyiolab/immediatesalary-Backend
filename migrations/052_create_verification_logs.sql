-- Migration: Create Verification Audit Logs
-- Date: 2024-05-17
-- Description: Centralized immutable audit trail for all verification pipeline events.

CREATE TABLE IF NOT EXISTS `tbl_verification_audit_logs` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `user_id` INT UNSIGNED NOT NULL,
  `application_id` INT UNSIGNED DEFAULT NULL,
  `module` VARCHAR(50) NOT NULL COMMENT 'PAN, AADHAAR, BANK, SELFIE, UAN, PROFESSIONAL',
  `reference_id` INT UNSIGNED NOT NULL COMMENT 'ID of the record in the specific verification table',
  `action` VARCHAR(100) NOT NULL COMMENT 'API_INITIATED, API_FAILED, CUSTOMER_UPDATED, ADMIN_OVERRIDE, MAX_RETRY_REACHED, VERIFIED',
  `workflow_status` VARCHAR(50) NOT NULL COMMENT 'Status at the time of log',
  `reason_code` VARCHAR(100) DEFAULT NULL,
  `details` JSON DEFAULT NULL COMMENT 'Full request/response payload or change diff',
  `actor_type` ENUM('SYSTEM', 'CUSTOMER', 'ADMIN') NOT NULL DEFAULT 'SYSTEM',
  `actor_id` INT UNSIGNED DEFAULT NULL COMMENT 'User ID or Admin ID',
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_user_module` (`user_id`, `module`),
  KEY `idx_application` (`application_id`),
  KEY `idx_reference` (`module`, `reference_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
