-- Migration: Create tbl_mandate_registrations
-- Tracks NACH and UPI mandate registration requests via DigiO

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
  `status` enum('initiated','pending','registered','failed','cancelled') NOT NULL DEFAULT 'initiated',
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
