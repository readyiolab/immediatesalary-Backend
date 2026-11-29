-- Migration: 015_collections_schema.sql
-- Description: Adds tables for enhanced Collections Workflow (Buckets, Agent Allocation, PTP, Settlements)

SET FOREIGN_KEY_CHECKS=0;

-- 1. Collection Buckets (e.g., DPD 1-30, 31-60)
CREATE TABLE IF NOT EXISTS `tbl_collection_buckets` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `bucket_code` varchar(50) NOT NULL,
  `bucket_name` varchar(100) NOT NULL,
  `min_dpd` int(11) NOT NULL DEFAULT 0,
  `max_dpd` int(11) NOT NULL DEFAULT 9999,
  `strategy_description` text DEFAULT NULL,
  `is_active` tinyint(1) DEFAULT 1,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_bucket_code` (`bucket_code`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Insert default buckets
INSERT IGNORE INTO `tbl_collection_buckets` (`bucket_code`, `bucket_name`, `min_dpd`, `max_dpd`, `strategy_description`) VALUES
('VINTAGE', 'Pre-Due / Welcome', -30, -1, 'Gentle reminders before due date'),
('DPD_0', 'Just Due', 0, 0, 'Due Today calls'),
('DPD_1_30', 'Bucket 1 (1-30 Days)', 1, 30, 'Early delinquency bucket'),
('DPD_31_60', 'Bucket 2 (31-60 Days)', 31, 60, 'Mid-stage delinquency'),
('DPD_60_PLUS', 'Bucket 3 (60+ Days)', 61, 9999, 'Late-stage recovery & legal');

-- 2. Agent Allocation (Maps Admins to Buckets)
CREATE TABLE IF NOT EXISTS `tbl_collection_agents` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `admin_id` int(10) unsigned NOT NULL,
  `bucket_id` int(11) NOT NULL,
  `daily_workload_limit` int(11) DEFAULT 50,
  `is_active` tinyint(1) DEFAULT 1,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_admin_bucket` (`admin_id`, `bucket_id`),
  CONSTRAINT `fk_coll_agent_admin` FOREIGN KEY (`admin_id`) REFERENCES `tbl_admins` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_coll_agent_bucket` FOREIGN KEY (`bucket_id`) REFERENCES `tbl_collection_buckets` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- 3. Promise To Pay (PTP) Tracking
CREATE TABLE IF NOT EXISTS `tbl_collection_ptp` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `loan_application_id` int(10) unsigned NOT NULL,
  `user_id` int(10) unsigned NOT NULL,
  `created_by_admin` int(10) unsigned NOT NULL,
  `promise_date` date NOT NULL,
  `promise_amount` decimal(12,2) NOT NULL,
  `ptp_status` enum('pending', 'kept', 'broken', 'cancelled') DEFAULT 'pending',
  `remarks` text DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_ptp_loan` (`loan_application_id`),
  KEY `idx_ptp_date` (`promise_date`),
  KEY `idx_ptp_status` (`ptp_status`),
  CONSTRAINT `fk_ptp_loan` FOREIGN KEY (`loan_application_id`) REFERENCES `tbl_loan_applications` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_ptp_user` FOREIGN KEY (`user_id`) REFERENCES `tbl_users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_ptp_admin` FOREIGN KEY (`created_by_admin`) REFERENCES `tbl_admins` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- 4. Settlement Requests (Maker-Checker Flow)
CREATE TABLE IF NOT EXISTS `tbl_settlement_requests` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `loan_application_id` int(10) unsigned NOT NULL,
  `user_id` int(10) unsigned NOT NULL,
  `requested_by_admin` int(10) unsigned NOT NULL,
  `original_due_amount` decimal(12,2) NOT NULL,
  `proposed_settlement_amount` decimal(12,2) NOT NULL,
  `reason_for_settlement` text NOT NULL,
  `status` enum('pending_approval', 'approved', 'rejected', 'settlement_paid', 'failed') DEFAULT 'pending_approval',
  `approved_by_admin` int(10) unsigned DEFAULT NULL,
  `approval_remarks` text DEFAULT NULL,
  `action_taken_at` datetime DEFAULT NULL,
  `valid_until_date` date DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_settle_loan` (`loan_application_id`),
  KEY `idx_settle_status` (`status`),
  CONSTRAINT `fk_settle_loan` FOREIGN KEY (`loan_application_id`) REFERENCES `tbl_loan_applications` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_settle_user` FOREIGN KEY (`user_id`) REFERENCES `tbl_users` (`id`),
  CONSTRAINT `fk_settle_maker` FOREIGN KEY (`requested_by_admin`) REFERENCES `tbl_admins` (`id`),
  CONSTRAINT `fk_settle_checker` FOREIGN KEY (`approved_by_admin`) REFERENCES `tbl_admins` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

SET FOREIGN_KEY_CHECKS=1;
