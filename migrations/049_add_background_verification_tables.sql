
-- Migration: Add Background Verification Tables
-- Date: 2024-05-12

-- Employment Verification (UAN)
CREATE TABLE IF NOT EXISTS `tbl_uan_verifications` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `user_id` INT NOT NULL,
  `application_id` INT DEFAULT NULL,
  `uan` VARCHAR(20) DEFAULT NULL,
  `mobile_number` VARCHAR(15) DEFAULT NULL,
  `unique_request_id` VARCHAR(100) NOT NULL,
  `status` ENUM('initiated', 'success', 'failed') DEFAULT 'initiated',
  `employment_history` JSON DEFAULT NULL,
  `moonlighting_detected` TINYINT(1) DEFAULT 0,
  `verification_response` JSON DEFAULT NULL,
  `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `idx_unique_request_id` (`unique_request_id`),
  KEY `idx_user_id` (`user_id`),
  KEY `idx_application_id` (`application_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Professional Verification
CREATE TABLE IF NOT EXISTS `tbl_professional_verifications` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `user_id` INT NOT NULL,
  `application_id` INT DEFAULT NULL,
  `id_type` ENUM('ICWAI_FIRM', 'ICWAI_FIRM_MEMBER', 'ICSI_MEMBER') NOT NULL,
  `membership_number` VARCHAR(50) DEFAULT NULL,
  `cp_number` VARCHAR(50) DEFAULT NULL,
  `unique_request_id` VARCHAR(100) NOT NULL,
  `status` ENUM('initiated', 'success', 'failed') DEFAULT 'initiated',
  `verification_response` JSON DEFAULT NULL,
  `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `idx_unique_request_id` (`unique_request_id`),
  KEY `idx_user_id` (`user_id`),
  KEY `idx_application_id` (`application_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
