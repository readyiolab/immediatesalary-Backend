-- Migration: 016_case_management.sql
-- Description: Adds tables for Case Management and Ticketing, including SLA escalations and internal comments.

SET FOREIGN_KEY_CHECKS=0;

-- 1. Cases / Tickets
CREATE TABLE IF NOT EXISTS `tbl_cases` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `ticket_number` varchar(50) NOT NULL,
  `loan_application_id` int(10) unsigned DEFAULT NULL,
  `user_id` int(10) unsigned DEFAULT NULL,
  `category` enum('document_issue', 'payment_issue', 'technical', 'complaint', 'general_inquiry') NOT NULL,
  `priority` enum('low', 'medium', 'high', 'critical') DEFAULT 'medium',
  `status` enum('open', 'in_progress', 'escalated', 'resolved', 'closed') DEFAULT 'open',
  `subject` varchar(255) NOT NULL,
  `description` text NOT NULL,
  `assigned_to_admin` int(10) unsigned DEFAULT NULL,
  `created_by_admin` int(10) unsigned DEFAULT NULL,
  `sla_due_at` datetime DEFAULT NULL,
  `escalated_at` datetime DEFAULT NULL,
  `escalated_to_admin` int(10) unsigned DEFAULT NULL,
  `resolved_at` datetime DEFAULT NULL,
  `resolution_notes` text DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_ticket_number` (`ticket_number`),
  KEY `idx_cases_loan` (`loan_application_id`),
  KEY `idx_cases_user` (`user_id`),
  KEY `idx_cases_status` (`status`),
  KEY `idx_cases_priority` (`priority`),
  KEY `idx_cases_assigned` (`assigned_to_admin`),
  CONSTRAINT `fk_cases_loan` FOREIGN KEY (`loan_application_id`) REFERENCES `tbl_loan_applications` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_cases_user` FOREIGN KEY (`user_id`) REFERENCES `tbl_users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_cases_assignee` FOREIGN KEY (`assigned_to_admin`) REFERENCES `tbl_admins` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_cases_creator` FOREIGN KEY (`created_by_admin`) REFERENCES `tbl_admins` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_cases_escalated` FOREIGN KEY (`escalated_to_admin`) REFERENCES `tbl_admins` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- 2. Case Comments / Thread
CREATE TABLE IF NOT EXISTS `tbl_case_comments` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `case_id` int(11) NOT NULL,
  `admin_id` int(10) unsigned DEFAULT NULL COMMENT 'NULL if commented by user via app interface',
  `user_id` int(10) unsigned DEFAULT NULL COMMENT 'NULL if commented by admin',
  `comment_type` enum('public', 'internal') DEFAULT 'public' COMMENT 'Internal notes only visible to admins',
  `comment_text` text NOT NULL,
  `attachment_url` varchar(500) DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_comment_case` (`case_id`),
  CONSTRAINT `fk_comment_case` FOREIGN KEY (`case_id`) REFERENCES `tbl_cases` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_comment_admin` FOREIGN KEY (`admin_id`) REFERENCES `tbl_admins` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_comment_user` FOREIGN KEY (`user_id`) REFERENCES `tbl_users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Note: We will reuse the existing `tbl_admin_activity_logs` for audit trails.
-- To better support Trace IDs across the app, we can add a trace_id to the existing logs table later if needed,
-- but the built-in system is perfectly fine for now.

SET FOREIGN_KEY_CHECKS=1;
