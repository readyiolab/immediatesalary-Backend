-- Create Table for BRE Evaluations
-- This table stores the detailed results of the Business Rule Engine evaluation for each loan application

CREATE TABLE IF NOT EXISTS `tbl_bre_evaluations` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `loan_application_id` int(11) NOT NULL,
  `policy_id` int(11) DEFAULT NULL,
  `user_id` int(11) NOT NULL,
  `overall_decision` enum('auto_approved','manual_review','auto_rejected') NOT NULL,
  `total_rules_evaluated` int(11) DEFAULT 0,
  `rules_passed` int(11) DEFAULT 0,
  `rules_failed` int(11) DEFAULT 0,
  `rules_warning` int(11) DEFAULT 0,
  `approval_score` decimal(5,2) DEFAULT 0.00 COMMENT 'Percentage of rules passed',
  `risk_score` decimal(5,2) DEFAULT 0.00 COMMENT 'Risk assessment score',
  `evaluation_results` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL COMMENT 'Detailed rule-by-rule results',
  `failed_rules` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL COMMENT 'List of failed rule codes with reasons',
  `requires_manual_review` tinyint(1) DEFAULT 0,
  `manual_review_reason` text DEFAULT NULL,
  `manual_decision` enum('approved','rejected','pending') DEFAULT 'pending',
  `manual_decision_by` int(11) DEFAULT NULL,
  `manual_decision_at` timestamp NULL DEFAULT NULL,
  `manual_decision_notes` text DEFAULT NULL,
  `evaluated_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_application` (`loan_application_id`),
  KEY `idx_user` (`user_id`),
  KEY `idx_decision` (`overall_decision`),
  KEY `idx_manual_review` (`requires_manual_review`),
  KEY `idx_evaluated_at` (`evaluated_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
