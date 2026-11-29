-- =============================================================================
-- 177_vio_cibil_reports.sql
-- Staff-triggered TransUnion CIBIL pulls via Vio API (separate from Digitap CRIF).
-- =============================================================================

CREATE TABLE IF NOT EXISTS `tbl_vio_cibil_reports` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `user_id` int(11) NOT NULL,
  `loan_application_id` int(11) NOT NULL,
  `reference_id` varchar(255) DEFAULT NULL,
  `vio_check_id` varchar(128) DEFAULT NULL,
  `status` varchar(32) NOT NULL DEFAULT 'pending',
  `cibil_score` int(11) DEFAULT NULL,
  `html_url` text DEFAULT NULL,
  `provider_message` varchar(512) DEFAULT NULL,
  `error_message` varchar(1000) DEFAULT NULL,
  `raw_json` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL,
  `parsed_json` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_vio_cibil_user_app` (`user_id`, `loan_application_id`, `id`),
  KEY `idx_vio_cibil_check` (`vio_check_id`),
  KEY `idx_vio_cibil_app` (`loan_application_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
