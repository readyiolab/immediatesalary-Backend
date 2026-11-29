-- Consolidated Database Schema
-- Generated to combine beforesalary_clean.sql and migrations/

SET FOREIGN_KEY_CHECKS=0;

-- --- Base Schema ---
-- BeforeSalary Clean Database Schema Dump
-- Generated automatically to sync all migrations



DROP TABLE IF EXISTS `tbl_admin_activity_logs`;
CREATE TABLE `tbl_admin_activity_logs` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `admin_id` int(10) unsigned NOT NULL,
  `action_type` varchar(100) NOT NULL,
  `target_table` varchar(100) DEFAULT NULL,
  `target_id` int(10) unsigned DEFAULT NULL,
  `target_user_id` int(10) unsigned DEFAULT NULL,
  `old_data` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL,
  `new_data` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL,
  `ip_address` varchar(255) DEFAULT NULL,
  `user_agent` varchar(500) DEFAULT NULL,
  `created_at` datetime DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_admin_id` (`admin_id`),
  KEY `idx_action_type` (`action_type`),
  KEY `idx_target_user` (`target_user_id`),
  KEY `idx_created_at` (`created_at`),
  CONSTRAINT `fk_log_admin` FOREIGN KEY (`admin_id`) REFERENCES `tbl_admins` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB AUTO_INCREMENT=60 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP TABLE IF EXISTS `tbl_admins`;
CREATE TABLE `tbl_admins` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `uuid` varchar(36) NOT NULL,
  `full_name` varchar(255) NOT NULL,
  `email` varchar(255) NOT NULL,
  `mobile` varchar(15) NOT NULL,
  `password` varchar(255) DEFAULT NULL,
  `role` enum('admin','super_admin','viewer') DEFAULT 'admin',
  `role_id` int(11) DEFAULT NULL,
  `assigned_statuses` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL,
  `created_by` int(11) DEFAULT NULL,
  `status` enum('active','inactive','blocked') DEFAULT 'active',
  `is_email_verified` tinyint(1) DEFAULT 0,
  `two_factor_enabled` tinyint(1) DEFAULT 0,
  `two_factor_secret` varchar(255) DEFAULT NULL,
  `last_login` datetime DEFAULT NULL,
  `created_at` datetime DEFAULT current_timestamp(),
  `updated_at` datetime DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_uuid` (`uuid`),
  UNIQUE KEY `uk_email` (`email`),
  UNIQUE KEY `uk_mobile` (`mobile`)
) ENGINE=InnoDB AUTO_INCREMENT=8 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;



DELETE FROM `tbl_admins` WHERE `id` > 0;

-- tbl_admins: no baked-in accounts. Run npm run prod:fresh-seed after migrate.


DROP TABLE IF EXISTS `tbl_application_status_history`;
CREATE TABLE `tbl_application_status_history` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `application_id` int(11) NOT NULL,
  `from_status` varchar(50) DEFAULT NULL,
  `to_status` varchar(50) NOT NULL,
  `changed_by` int(11) DEFAULT NULL,
  `changed_by_type` enum('user','admin','system') DEFAULT 'system',
  `notes` text DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_application_id` (`application_id`),
  KEY `idx_to_status` (`to_status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

DROP TABLE IF EXISTS `tbl_application_statuses`;
CREATE TABLE `tbl_application_statuses` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `status_code` varchar(50) NOT NULL,
  `customer_display_name` varchar(100) NOT NULL,
  `admin_display_name` varchar(100) NOT NULL,
  `status_type` enum('customer','admin','both') DEFAULT 'both',
  `status_order` int(11) DEFAULT 0,
  `color_code` varchar(20) DEFAULT '#6B7280',
  `is_active` tinyint(1) DEFAULT 1,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `status_code` (`status_code`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

DROP TABLE IF EXISTS `tbl_application_steps`;
CREATE TABLE `tbl_application_steps` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `user_id` int(10) unsigned NOT NULL,
  `loan_application_id` int(10) unsigned DEFAULT NULL,
  `step_name` enum('eligibility','ekyc','selfie','bank_statement','loan_offer','residence_proof','reference','disbursal_bank','esign') NOT NULL,
  `step_order` int(11) DEFAULT NULL,
  `step_status` enum('pending','in_progress','completed','failed','skipped') DEFAULT 'pending',
  `completed_at` datetime DEFAULT NULL,
  `metadata` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL,
  `created_at` datetime DEFAULT current_timestamp(),
  `updated_at` datetime DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_user_step` (`user_id`,`step_name`,`loan_application_id`),
  KEY `idx_loan_app` (`loan_application_id`),
  KEY `idx_status` (`step_status`),
  CONSTRAINT `fk_step_user` FOREIGN KEY (`user_id`) REFERENCES `tbl_users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB AUTO_INCREMENT=7 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP TABLE IF EXISTS `tbl_bank_statements`;
CREATE TABLE `tbl_bank_statements` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `user_id` int(10) unsigned NOT NULL,
  `loan_application_id` int(10) unsigned DEFAULT NULL,
  `fetch_type` enum('upload','aa_fetch','net_banking') DEFAULT 'upload',
  `bank_name` varchar(100) DEFAULT NULL,
  `account_number_masked` varchar(20) DEFAULT NULL,
  `ifsc_code` varchar(11) DEFAULT NULL,
  `statement_url` varchar(500) DEFAULT NULL,
  `file_format` varchar(100) DEFAULT NULL,
  `cloudinary_public_id` varchar(255) DEFAULT NULL,
  `statement_password` varchar(255) DEFAULT NULL,
  `statement_from_date` date DEFAULT NULL,
  `statement_to_date` date DEFAULT NULL,
  `analysis_status` enum('pending','processing','completed','failed') DEFAULT 'pending',
  `avg_monthly_balance` decimal(12,2) DEFAULT NULL,
  `total_credits` decimal(12,2) DEFAULT NULL,
  `total_debits` decimal(12,2) DEFAULT NULL,
  `salary_credits_count` int(11) DEFAULT NULL,
  `bounce_count` int(11) DEFAULT NULL,
  `analysis_report` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL,
  `aa_consent_id` varchar(255) DEFAULT NULL,
  `created_at` datetime DEFAULT current_timestamp(),
  `updated_at` datetime DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_user_id` (`user_id`),
  KEY `idx_analysis_status` (`analysis_status`),
  KEY `idx_bank_statements_loan_app` (`loan_application_id`),
  CONSTRAINT `fk_bank_statements_loan_app` FOREIGN KEY (`loan_application_id`) REFERENCES `tbl_loan_applications` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_statement_user` FOREIGN KEY (`user_id`) REFERENCES `tbl_users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB AUTO_INCREMENT=2 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP TABLE IF EXISTS `tbl_blocked_identifiers`;
CREATE TABLE `tbl_blocked_identifiers` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `identifier_type` enum('ip','device_id','pan','bank_account','mobile','email') NOT NULL,
  `identifier_value` varchar(255) NOT NULL,
  `reason` text DEFAULT NULL,
  `is_active` tinyint(1) DEFAULT 1,
  `blocked_by` int(11) DEFAULT NULL,
  `expires_at` timestamp NULL DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `unq_block` (`identifier_type`,`identifier_value`),
  KEY `idx_active` (`is_active`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

DROP TABLE IF EXISTS `tbl_blocked_locations`;
CREATE TABLE `tbl_blocked_locations` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `block_type` enum('state','pincode') NOT NULL COMMENT 'Whether blocking a state or specific pincode',
  `value` varchar(100) NOT NULL COMMENT 'State name or pincode value',
  `reason` varchar(500) DEFAULT NULL COMMENT 'Reason for blocking',
  `is_active` tinyint(1) DEFAULT 1,
  `created_by` int(11) DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_block_type_value` (`block_type`,`value`),
  KEY `idx_block_type` (`block_type`),
  KEY `idx_is_active` (`is_active`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP TABLE IF EXISTS `tbl_bre_evaluations`;
CREATE TABLE `tbl_bre_evaluations` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `loan_application_id` int(11) NOT NULL,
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
) ENGINE=InnoDB AUTO_INCREMENT=2 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

DROP TABLE IF EXISTS `tbl_bre_fields_master`;
CREATE TABLE `tbl_bre_fields_master` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `field_key` varchar(100) NOT NULL,
  `field_label` varchar(150) NOT NULL,
  `field_type` enum('string','number','boolean','array','date','json') NOT NULL DEFAULT 'string',
  `field_category` varchar(100) NOT NULL DEFAULT 'General',
  `allowed_operators` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL,
  `allowed_values` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL,
  `help_text` text DEFAULT NULL,
  `source_table` varchar(100) DEFAULT NULL,
  `source_column` varchar(100) DEFAULT NULL,
  `is_active` tinyint(1) NOT NULL DEFAULT 1,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_field_key` (`field_key`),
  KEY `idx_field_category` (`field_category`),
  KEY `idx_field_active` (`is_active`)
) ENGINE=InnoDB AUTO_INCREMENT=101 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

DROP TABLE IF EXISTS `tbl_bre_policies`;
CREATE TABLE `tbl_bre_policies` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `policy_code` varchar(100) NOT NULL,
  `policy_name` varchar(150) NOT NULL,
  `policy_description` text DEFAULT NULL,
  `rule_type` varchar(50) DEFAULT NULL,
  `rule_tree` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL,
  `status` enum('draft','published','archived') NOT NULL DEFAULT 'draft',
  `version_no` int(11) NOT NULL DEFAULT 1,
  `is_default` tinyint(1) NOT NULL DEFAULT 0,
  `is_active` tinyint(1) NOT NULL DEFAULT 1,
  `created_by` int(11) DEFAULT NULL,
  `updated_by` int(11) DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_policy_code_version` (`policy_code`,`version_no`),
  KEY `idx_policy_status` (`status`),
  KEY `idx_policy_default` (`is_default`)
) ENGINE=InnoDB AUTO_INCREMENT=2 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

INSERT INTO `tbl_bre_policies` (`id`, `policy_code`, `policy_name`, `policy_description`, `status`, `version_no`, `is_default`, `is_active`) VALUES
(1, 'DEFAULT_ELIGIBILITY', 'Default Loan Eligibility Policy', 'Standard eligibility rules for all loan applicants', 'published', 1, 1, 1);


DROP TABLE IF EXISTS `tbl_bre_policy_rules`;
CREATE TABLE `tbl_bre_policy_rules` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `policy_id` int(11) NOT NULL,
  `rule_id` int(11) NOT NULL,
  `priority_override` int(11) DEFAULT NULL,
  `is_active` tinyint(1) NOT NULL DEFAULT 1,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_policy_rule` (`policy_id`,`rule_id`),
  KEY `idx_policy_rule_policy` (`policy_id`),
  KEY `idx_policy_rule_rule` (`rule_id`),
  CONSTRAINT `fk_bre_policy_rules_policy` FOREIGN KEY (`policy_id`) REFERENCES `tbl_bre_policies` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_bre_policy_rules_rule` FOREIGN KEY (`rule_id`) REFERENCES `tbl_bre_rules` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB AUTO_INCREMENT=32 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

DROP TABLE IF EXISTS `tbl_bre_rule_categories`;
CREATE TABLE `tbl_bre_rule_categories` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `category_name` varchar(100) NOT NULL,
  `category_description` text DEFAULT NULL,
  `display_order` int(11) DEFAULT 0,
  `is_active` tinyint(1) DEFAULT 1,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `category_name` (`category_name`),
  KEY `idx_active` (`is_active`),
  KEY `idx_order` (`display_order`)
) ENGINE=InnoDB AUTO_INCREMENT=11 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;



DROP TABLE IF EXISTS `tbl_bre_rule_history`;
CREATE TABLE `tbl_bre_rule_history` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `rule_id` int(11) NOT NULL,
  `action` enum('created','updated','activated','deactivated','deleted') NOT NULL,
  `old_value` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL COMMENT 'Previous rule configuration',
  `new_value` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL COMMENT 'New rule configuration',
  `changed_by` int(11) NOT NULL,
  `change_reason` text DEFAULT NULL,
  `changed_at` timestamp NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_rule` (`rule_id`),
  KEY `idx_changed_at` (`changed_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

DROP TABLE IF EXISTS `tbl_bre_rule_versions`;
CREATE TABLE `tbl_bre_rule_versions` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `rule_id` int(11) NOT NULL,
  `version_no` int(11) NOT NULL DEFAULT 1,
  `snapshot` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  `change_summary` text DEFAULT NULL,
  `created_by` int(11) DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_rule_version` (`rule_id`,`version_no`),
  KEY `idx_rule_versions_rule` (`rule_id`),
  CONSTRAINT `fk_bre_rule_versions_rule` FOREIGN KEY (`rule_id`) REFERENCES `tbl_bre_rules` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

DROP TABLE IF EXISTS `tbl_bre_rules`;
CREATE TABLE `tbl_bre_rules` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `rule_code` varchar(50) NOT NULL COMMENT 'Unique identifier for rule',
  `rule_name` varchar(200) NOT NULL COMMENT 'Display name of rule',
  `rule_description` text DEFAULT NULL COMMENT 'Detailed description',
  `category_id` int(11) NOT NULL COMMENT 'Category reference',
  `rule_type` enum('eligibility','approval','amount_limit','tenure_limit','risk_assessment') DEFAULT 'eligibility',
  `field_name` varchar(100) NOT NULL COMMENT 'Database field or calculated field name',
  `operator` enum('=','!=','>','<','>=','<=','IN','NOT_IN','BETWEEN','CONTAINS','NOT_CONTAINS','IS_NULL','IS_NOT_NULL','REGEX') NOT NULL,
  `value_type` enum('number','string','boolean','date','array','json') DEFAULT 'number',
  `expected_value` text DEFAULT NULL COMMENT 'Expected value(s) - JSON for complex values',
  `conditional_field` varchar(100) DEFAULT NULL COMMENT 'Secondary field for complex conditions',
  `conditional_operator` enum('=','!=','>','<','>=','<=','IN','NOT_IN') DEFAULT NULL,
  `conditional_value` text DEFAULT NULL COMMENT 'Secondary condition value',
  `priority` int(11) DEFAULT 100 COMMENT 'Lower number = higher priority',
  `is_mandatory` tinyint(1) DEFAULT 1 COMMENT '1=Must pass for auto-approval, 0=Warning only',
  `failure_action` enum('reject','manual_review','warning') DEFAULT 'manual_review',
  `failure_message` text DEFAULT NULL COMMENT 'Message shown when rule fails',
  `is_active` tinyint(1) DEFAULT 1,
  `created_by` int(11) DEFAULT NULL,
  `updated_by` int(11) DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `rule_code` (`rule_code`),
  KEY `idx_rule_code` (`rule_code`),
  KEY `idx_category` (`category_id`),
  KEY `idx_active` (`is_active`),
  KEY `idx_priority` (`priority`),
  KEY `idx_type` (`rule_type`),
  CONSTRAINT `fk_bre_rule_category` FOREIGN KEY (`category_id`) REFERENCES `tbl_bre_rule_categories` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB AUTO_INCREMENT=18 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;



DROP TABLE IF EXISTS `tbl_bre_simulations`;
CREATE TABLE `tbl_bre_simulations` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `policy_id` int(11) DEFAULT NULL,
  `rule_type` varchar(50) DEFAULT NULL,
  `input_payload` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  `overall_decision` varchar(50) DEFAULT NULL,
  `approval_score` decimal(5,2) DEFAULT NULL,
  `risk_score` decimal(5,2) DEFAULT NULL,
  `evaluation_results` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL,
  `created_by` int(11) DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_bre_simulations_policy` (`policy_id`),
  KEY `idx_bre_simulations_created_at` (`created_at`),
  CONSTRAINT `fk_bre_simulations_policy` FOREIGN KEY (`policy_id`) REFERENCES `tbl_bre_policies` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

DROP TABLE IF EXISTS `tbl_call_logs`;
CREATE TABLE `tbl_call_logs` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `admin_id` int(10) unsigned NOT NULL,
  `user_id` int(10) unsigned NOT NULL,
  `application_id` int(10) unsigned DEFAULT NULL,
  `call_status` varchar(50) NOT NULL,
  `remarks` text DEFAULT NULL,
  `created_at` datetime DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_admin_id` (`admin_id`),
  KEY `idx_user_id` (`user_id`),
  KEY `idx_app_id` (`application_id`),
  CONSTRAINT `fk_call_admin` FOREIGN KEY (`admin_id`) REFERENCES `tbl_admins` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_call_loan` FOREIGN KEY (`application_id`) REFERENCES `tbl_loan_applications` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_call_user` FOREIGN KEY (`user_id`) REFERENCES `tbl_users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP TABLE IF EXISTS `tbl_cibil_reports`;
CREATE TABLE `tbl_cibil_reports` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `user_id` int(11) NOT NULL,
  `cibil_score` int(11) DEFAULT NULL COMMENT 'Credit score (300-900)',
  `score_date` date DEFAULT NULL COMMENT 'Date of score generation',
  `total_accounts` int(11) DEFAULT 0,
  `active_accounts` int(11) DEFAULT 0,
  `closed_accounts` int(11) DEFAULT 0,
  `total_credit_limit` decimal(10,2) DEFAULT 0.00,
  `total_outstanding` decimal(10,2) DEFAULT 0.00,
  `credit_utilization_percent` decimal(5,2) DEFAULT 0.00,
  `total_overdue_amount` decimal(10,2) DEFAULT 0.00 COMMENT 'Total overdue across all accounts',
  `overdue_accounts_count` int(11) DEFAULT 0,
  `days_past_due` int(11) DEFAULT 0 COMMENT 'Maximum days past due',
  `hard_inquiries_6months` int(11) DEFAULT 0,
  `hard_inquiries_12months` int(11) DEFAULT 0,
  `oldest_account_date` date DEFAULT NULL,
  `newest_account_date` date DEFAULT NULL,
  `credit_history_length_months` int(11) DEFAULT 0,
  `total_loans` int(11) DEFAULT 0,
  `secured_loans` int(11) DEFAULT 0,
  `unsecured_loans` int(11) DEFAULT 0,
  `on_time_payments_percent` decimal(5,2) DEFAULT 0.00,
  `late_payments_count` int(11) DEFAULT 0,
  `defaults_count` int(11) DEFAULT 0,
  `settlements_count` int(11) DEFAULT 0,
  `report_id` varchar(100) DEFAULT NULL COMMENT 'CIBIL report reference ID',
  `report_date` date DEFAULT NULL,
  `report_fetched_via` enum('api','manual','uploaded') DEFAULT 'api',
  `raw_report_json` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL COMMENT 'Complete CIBIL report in JSON format',
  `is_verified` tinyint(1) DEFAULT 0,
  `verification_status` enum('pending','verified','failed','expired') DEFAULT 'pending',
  `expires_at` date DEFAULT NULL COMMENT 'CIBIL report validity date',
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_user` (`user_id`),
  KEY `idx_score` (`cibil_score`),
  KEY `idx_created` (`created_at`),
  KEY `idx_verification` (`verification_status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

DROP TABLE IF EXISTS `tbl_disbursal_bank_details`;
CREATE TABLE `tbl_disbursal_bank_details` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `user_id` int(10) unsigned NOT NULL,
  `account_holder_name` varchar(255) NOT NULL,
  `account_number` varchar(30) NOT NULL,
  `account_number_masked` varchar(30) NOT NULL,
  `ifsc_code` varchar(11) NOT NULL,
  `upi_id` varchar(100) DEFAULT NULL COMMENT 'UPI ID for disbursement (e.g. user@paytm, 9876543210@ybl)',
  `bank_name` varchar(100) DEFAULT NULL,
  `branch_name` varchar(255) DEFAULT NULL,
  `account_type` enum('savings','current') DEFAULT 'savings',
  `is_verified` tinyint(1) DEFAULT 0,
  `penny_drop_status` enum('pending','initiated','success','failed') DEFAULT 'pending',
  `penny_drop_response` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL,
  `penny_drop_ref` varchar(100) DEFAULT NULL,
  `is_primary` tinyint(1) DEFAULT 1,
  `created_at` datetime DEFAULT current_timestamp(),
  `updated_at` datetime DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_user_id` (`user_id`),
  KEY `idx_account` (`account_number`),
  KEY `idx_verified` (`is_verified`),
  CONSTRAINT `fk_bank_user` FOREIGN KEY (`user_id`) REFERENCES `tbl_users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB AUTO_INCREMENT=2 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP TABLE IF EXISTS `tbl_disbursements`;
CREATE TABLE `tbl_disbursements` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `loan_application_id` int(10) unsigned NOT NULL,
  `user_id` int(10) unsigned NOT NULL,
  `disbursal_bank_id` int(10) unsigned NOT NULL,
  `amount` decimal(12,2) NOT NULL,
  `transaction_id` varchar(100) DEFAULT NULL,
  `utr_number` varchar(50) DEFAULT NULL,
  `payment_mode` enum('imps','neft','rtgs','upi') DEFAULT 'imps',
  `status` enum('initiated','processing','success','failed','reversed') DEFAULT 'initiated',
  `failure_reason` varchar(255) DEFAULT NULL,
  `disbursed_at` datetime DEFAULT NULL,
  `created_at` datetime DEFAULT current_timestamp(),
  `updated_at` datetime DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_loan_app` (`loan_application_id`),
  KEY `idx_user_id` (`user_id`),
  KEY `idx_status` (`status`),
  KEY `idx_transaction` (`transaction_id`),
  KEY `fk_disbursement_bank` (`disbursal_bank_id`),
  CONSTRAINT `fk_disbursement_bank` FOREIGN KEY (`disbursal_bank_id`) REFERENCES `tbl_disbursal_bank_details` (`id`),
  CONSTRAINT `fk_disbursement_loan` FOREIGN KEY (`loan_application_id`) REFERENCES `tbl_loan_applications` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_disbursement_user` FOREIGN KEY (`user_id`) REFERENCES `tbl_users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP TABLE IF EXISTS `tbl_ekyc_verifications`;
CREATE TABLE `tbl_ekyc_verifications` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `user_id` int(10) unsigned NOT NULL,
  `kyc_type` enum('digilocker','aadhaar_otp','manual') DEFAULT 'digilocker',
  `digilocker_code` varchar(255) DEFAULT NULL,
  `digilocker_token` varchar(500) DEFAULT NULL,
  `aadhaar_number_masked` varchar(16) DEFAULT NULL,
  `aadhaar_name` varchar(255) DEFAULT NULL,
  `aadhaar_dob` date DEFAULT NULL,
  `aadhaar_gender` varchar(10) DEFAULT NULL,
  `aadhaar_address` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL,
  `aadhaar_photo_url` varchar(500) DEFAULT NULL,
  `verification_status` enum('pending','verified','failed','expired') DEFAULT 'pending',
  `verification_response` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL,
  `verified_at` datetime DEFAULT NULL,
  `created_at` datetime DEFAULT current_timestamp(),
  `updated_at` datetime DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_user_id` (`user_id`),
  KEY `idx_status` (`verification_status`),
  KEY `idx_digilocker_code` (`digilocker_code`),
  CONSTRAINT `fk_ekyc_user` FOREIGN KEY (`user_id`) REFERENCES `tbl_users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB AUTO_INCREMENT=2 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP TABLE IF EXISTS `tbl_pan_verifications`;
CREATE TABLE `tbl_pan_verifications` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `user_id` int(10) unsigned NOT NULL,
  `pan_number` varchar(10) NOT NULL,
  `full_name` varchar(255) DEFAULT NULL,
  `dob` date DEFAULT NULL,
  `category` varchar(50) DEFAULT NULL,
  `status` varchar(20) DEFAULT 'invalid',
  `name_match` tinyint(1) DEFAULT 0,
  `dob_match` tinyint(1) DEFAULT 0,
  `aadhaar_seeding` varchar(20) DEFAULT 'na',
  `remarks` text DEFAULT NULL,
  `verification_response` JSON DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `fk_pan_user` (`user_id`),
  CONSTRAINT `fk_pan_user` FOREIGN KEY (`user_id`) REFERENCES `tbl_users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

DROP TABLE IF EXISTS `tbl_esign_documents`;
CREATE TABLE `tbl_esign_documents` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `user_id` int(10) unsigned NOT NULL,
  `loan_application_id` int(10) unsigned NOT NULL,
  `document_type` enum('loan_agreement','sanction_letter','nach_mandate','other') DEFAULT 'loan_agreement',
  `document_url` varchar(500) DEFAULT NULL,
  `file_format` varchar(100) DEFAULT NULL,
  `esign_provider` enum('leegality','digio','signdesk','other') DEFAULT 'leegality',
  `esign_request_id` varchar(255) DEFAULT NULL,
  `esign_status` enum('pending','sent','viewed','signed','expired','failed','cancelled') DEFAULT 'pending',
  `signed_document_url` varchar(500) DEFAULT NULL,
  `esign_response` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL,
  `ip_address` varchar(255) DEFAULT NULL,
  `signed_at` datetime DEFAULT NULL,
  `expires_at` datetime DEFAULT NULL,
  `created_at` datetime DEFAULT current_timestamp(),
  `updated_at` datetime DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_user_id` (`user_id`),
  KEY `idx_loan_app` (`loan_application_id`),
  KEY `idx_request_id` (`esign_request_id`),
  KEY `idx_status` (`esign_status`),
  CONSTRAINT `fk_esign_loan` FOREIGN KEY (`loan_application_id`) REFERENCES `tbl_loan_applications` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_esign_user` FOREIGN KEY (`user_id`) REFERENCES `tbl_users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP TABLE IF EXISTS `tbl_event_stream`;
CREATE TABLE `tbl_event_stream` (
  `id` bigint(20) NOT NULL AUTO_INCREMENT,
  `event_uuid` char(36) NOT NULL,
  `event_type` varchar(50) NOT NULL,
  `target_table` varchar(50) NOT NULL,
  `target_id` int(11) NOT NULL,
  `user_id` int(11) DEFAULT NULL,
  `admin_id` int(11) DEFAULT NULL,
  `payload` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL CHECK (json_valid(`payload`)),
  `metadata` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL CHECK (json_valid(`metadata`)),
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `event_uuid` (`event_uuid`),
  KEY `idx_target` (`target_table`,`target_id`),
  KEY `idx_event_type` (`event_type`),
  KEY `idx_user_id` (`user_id`),
  KEY `idx_created_at` (`created_at`)
) ENGINE=InnoDB AUTO_INCREMENT=8 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP TABLE IF EXISTS `tbl_fee_structures`;
CREATE TABLE `tbl_fee_structures` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `product_id` int(11) NOT NULL,
  `fee_code` varchar(50) NOT NULL,
  `fee_name` varchar(100) NOT NULL,
  `fee_type` enum('percentage','fixed') DEFAULT 'percentage',
  `min_value` decimal(10,4) DEFAULT 0.0000,
  `max_value` decimal(10,4) DEFAULT 0.0000,
  `default_value` decimal(10,4) DEFAULT 0.0000,
  `is_mandatory` tinyint(1) DEFAULT 1,
  `is_deducted_upfront` tinyint(1) DEFAULT 1,
  `display_order` int(11) DEFAULT 0,
  `is_active` tinyint(1) DEFAULT 1,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `unique_product_fee` (`product_id`,`fee_code`)
) ENGINE=InnoDB AUTO_INCREMENT=7 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

INSERT INTO `tbl_fee_structures` (`id`, `product_id`, `fee_code`, `fee_name`, `fee_type`, `min_value`, `max_value`, `default_value`, `is_mandatory`, `is_deducted_upfront`, `display_order`, `is_active`, `created_at`) VALUES
(1, 1, 'processing_fee', 'Processing Fee', 'percentage', 0.5000, 10.0000, 7.0000, 1, 1, 1, 0, '2026-02-01 12:12:15'),
(2, 1, 'platform_fee', 'Platform Fee', 'percentage', 0.0000, 5.0000, 2.0000, 1, 1, 2, 0, '2026-02-01 12:12:15'),
(3, 1, 'verification_charges', 'Verification Charges', 'percentage', 0.0000, 2.0000, 0.5000, 1, 1, 3, 0, '2026-02-01 12:12:15'),
(4, 1, 'convenience_charges', 'Convenience Charges', 'percentage', 0.0000, 2.0000, 0.5000, 1, 1, 4, 0, '2026-02-01 12:12:15'),
(5, 1, 'other_charges', 'Other Charges', 'percentage', 0.0000, 5.0000, 0.0000, 1, 1, 5, 0, '2026-02-01 12:12:15'),
(6, 1, 'process_fee', 'Platform Fee', 'percentage', 0.0000, 100.0000, 10.0000, 1, 1, 1, 1, '2026-02-01 12:46:20');


DROP TABLE IF EXISTS `tbl_idempotency_keys`;
CREATE TABLE `tbl_idempotency_keys` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `idempotency_key` varchar(255) NOT NULL,
  `user_id` int(10) unsigned DEFAULT NULL,
  `admin_id` int(10) unsigned DEFAULT NULL,
  `request_method` varchar(10) NOT NULL,
  `request_endpoint` varchar(255) NOT NULL,
  `response_status` int(11) NOT NULL,
  `response_body` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL CHECK (json_valid(`response_body`)),
  `created_at` datetime DEFAULT current_timestamp(),
  `expires_at` datetime DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `idempotency_key` (`idempotency_key`),
  KEY `idx_key` (`idempotency_key`),
  KEY `idx_expires` (`expires_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP TABLE IF EXISTS `tbl_ledger_entries`;
CREATE TABLE `tbl_ledger_entries` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `transaction_id` varchar(100) NOT NULL,
  `loan_application_id` int(10) unsigned DEFAULT NULL,
  `user_id` int(10) unsigned DEFAULT NULL,
  `account_type` enum('asset','liability','equity','revenue','expense') NOT NULL,
  `account_name` varchar(100) NOT NULL,
  `debit` decimal(15,2) DEFAULT 0.00,
  `credit` decimal(15,2) DEFAULT 0.00,
  `entry_type` varchar(50) NOT NULL,
  `description` text DEFAULT NULL,
  `created_at` datetime DEFAULT current_timestamp(),
  `admin_id` int(10) unsigned DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_tx` (`transaction_id`),
  KEY `idx_loan` (`loan_application_id`),
  KEY `idx_account` (`account_name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP TABLE IF EXISTS `tbl_loan_applications`;
CREATE TABLE `tbl_loan_applications` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `device_id` varchar(255) DEFAULT NULL,
  `ip_address` varchar(255) DEFAULT NULL,
  `user_id` int(10) unsigned NOT NULL,
  `product_id` int(11) DEFAULT 1,
  `application_number` varchar(50) NOT NULL,
  `purpose` varchar(255) DEFAULT NULL,
  `purpose_description` text DEFAULT NULL,
  `principal_amount` decimal(12,2) NOT NULL,
  `tenure_days` int(11) NOT NULL,
  `interest_rate_per_day` decimal(5,4) NOT NULL,
  `applied_interest_rate_daily` decimal(5,3) DEFAULT 1.000,
  `processing_fee_percent` decimal(5,2) NOT NULL,
  `total_deductions` decimal(12,2) DEFAULT 0.00,
  `total_repayment_amount` decimal(12,2) DEFAULT NULL,
  `disbursement_amount` decimal(12,2) DEFAULT NULL,
  `fee_breakdown` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL,
  `processing_fee_amount` decimal(12,2) NOT NULL,
  `interest_amount` decimal(12,2) NOT NULL,
  `total_payable` decimal(12,2) NOT NULL,
  `due_date` date NOT NULL,
  `approved_amount` decimal(12,2) DEFAULT NULL,
  `application_status` varchar(50) NOT NULL DEFAULT 'submitted',
  `is_fraud_flag` tinyint(1) DEFAULT 0,
  `admin_remarks` text DEFAULT NULL,
  `customer_status` varchar(50) DEFAULT 'draft',
  `internal_status` varchar(50) DEFAULT 'draft',
  `submitted_by` int(10) unsigned DEFAULT NULL,
  `assisted_token` varchar(255) DEFAULT NULL,
  `assigned_to` int(11) DEFAULT NULL,
  `assigned_at` datetime DEFAULT NULL,
  `last_call_at` datetime DEFAULT NULL,
  `last_call_status` varchar(50) DEFAULT NULL,
  `call_attempts` int DEFAULT 0,
  `follow_up_date` datetime DEFAULT NULL,
  `rejection_reason` text DEFAULT NULL,
  `approved_by` int(10) unsigned DEFAULT NULL,
  `approved_at` datetime DEFAULT NULL,
  `disbursed_at` datetime DEFAULT NULL,
  `closed_at` datetime DEFAULT NULL,
  `noc_url` varchar(255) DEFAULT NULL,
  `created_at` datetime DEFAULT current_timestamp(),
  `updated_at` datetime DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  `bre_decision` enum('auto_approved','manual_review','auto_rejected') DEFAULT NULL,
  `bre_approval_score` decimal(5,2) DEFAULT 0.00,
  `bre_risk_score` decimal(5,2) DEFAULT 0.00,
  `submitted_at` timestamp NULL DEFAULT NULL,
  `approved_tenure_months` int(11) DEFAULT NULL COMMENT 'Approved tenure in months',
  `approved_interest_rate` decimal(5,2) DEFAULT NULL COMMENT 'Annual interest rate %',
  `offer_sent_at` timestamp NULL DEFAULT NULL,
  `offer_token` varchar(100) DEFAULT NULL,
  `offer_accepted_at` timestamp NULL DEFAULT NULL,
  `video_declaration_url` varchar(500) DEFAULT NULL,
  `esign_status` enum('pending','completed','failed') DEFAULT 'pending',
  `mandate_status` enum('pending','registered','failed') DEFAULT 'pending',
  `mandate_type` enum('upi_autopay','nach','none') DEFAULT 'none',
  `esign_completed_at` datetime DEFAULT NULL,
  `requested_amount` decimal(10,2) DEFAULT 0.00,
  `video_verified_at` datetime DEFAULT NULL,
  `locked_by` int(10) unsigned DEFAULT NULL,
  `locked_at` datetime DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_application_number` (`application_number`),
  KEY `idx_user_id` (`user_id`),
  KEY `idx_status` (`application_status`),
  KEY `idx_due_date` (`due_date`),
  KEY `idx_created_at` (`created_at`),
  KEY `idx_loan_user_status` (`user_id`,`application_status`),
  KEY `idx_loan_status_date` (`application_status`,`created_at`),
  KEY `idx_locked_by` (`locked_by`),
  KEY `idx_assisted_token` (`assisted_token`),
  CONSTRAINT `fk_loan_locked_by` FOREIGN KEY (`locked_by`) REFERENCES `tbl_admins` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_loan_submitted_by` FOREIGN KEY (`submitted_by`) REFERENCES `tbl_admins` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_loan_user` FOREIGN KEY (`user_id`) REFERENCES `tbl_users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB AUTO_INCREMENT=2 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP TABLE IF EXISTS `tbl_loan_products`;
CREATE TABLE `tbl_loan_products` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `product_code` varchar(50) NOT NULL,
  `product_name` varchar(100) NOT NULL,
  `description` text DEFAULT NULL,
  `min_amount` decimal(12,2) DEFAULT 2000.00,
  `max_amount` decimal(12,2) DEFAULT 50000.00,
  `min_tenure_days` int(11) DEFAULT 5,
  `max_tenure_days` int(11) DEFAULT 45,
  `min_interest_rate_daily` decimal(5,3) DEFAULT 0.500,
  `max_interest_rate_daily` decimal(5,3) DEFAULT 2.000,
  `default_interest_rate_daily` decimal(5,3) DEFAULT 1.000,
  `repayment_type` enum('one_time','emi') DEFAULT 'one_time',
  `disbursement_mode` varchar(50) DEFAULT 'imps_upi',
  `auto_debit_type` varchar(50) DEFAULT 'upi_autopay',
  `is_active` tinyint(1) DEFAULT 1,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `product_code` (`product_code`)
) ENGINE=InnoDB AUTO_INCREMENT=2 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

INSERT INTO `tbl_loan_products` (`id`, `product_code`, `product_name`, `description`, `min_amount`, `max_amount`, `min_tenure_days`, `max_tenure_days`, `min_interest_rate_daily`, `max_interest_rate_daily`, `default_interest_rate_daily`, `repayment_type`, `disbursement_mode`, `auto_debit_type`, `is_active`, `created_at`, `updated_at`) VALUES
(1, 'SALARY_ADVANCE', 'Salary Advance Loan', 'Short-term salary advance with one-time repayment', 2000.00, 50000.00, 5, 45, 0.500, 2.000, 1.000, 'one_time', 'imps_upi', 'upi_autopay', 1, '2026-02-01 12:12:15', '2026-02-08 04:45:45');


DROP TABLE IF EXISTS `tbl_notifications`;

DROP TABLE IF EXISTS `tbl_otps`;
CREATE TABLE `tbl_otps` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `user_id` int(10) unsigned DEFAULT NULL,
  `mobile` varchar(15) DEFAULT NULL,
  `email` varchar(255) DEFAULT NULL,
  `otp` varchar(10) NOT NULL,
  `otp_type` enum('register','login','forgot_password','verification','verify_personal_email','verify_mobile','verify_office_email') NOT NULL,
  `is_used` tinyint(1) DEFAULT 0,
  `attempts` int(11) DEFAULT 0,
  `expires_at` datetime NOT NULL,
  `created_at` datetime DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_mobile_type` (`mobile`,`otp_type`),
  KEY `idx_user_id` (`user_id`),
  KEY `idx_expires` (`expires_at`),
  CONSTRAINT `fk_otp_user` FOREIGN KEY (`user_id`) REFERENCES `tbl_users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB AUTO_INCREMENT=2 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP TABLE IF EXISTS `tbl_reference_details`;
CREATE TABLE `tbl_reference_details` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `user_id` int(10) unsigned NOT NULL,
  `loan_application_id` int(10) unsigned DEFAULT NULL,
  `reference_type` enum('family','friend','colleague','employer','other') NOT NULL,
  `reference_name` varchar(255) NOT NULL,
  `reference_mobile` varchar(15) NOT NULL,
  `reference_email` varchar(255) DEFAULT NULL,
  `relationship` varchar(100) DEFAULT NULL,
  `verification_status` enum('pending','verified','failed') DEFAULT 'pending',
  `verification_response` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL,
  `verified_at` datetime DEFAULT NULL,
  `created_at` datetime DEFAULT current_timestamp(),
  `updated_at` datetime DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_user_id` (`user_id`),
  KEY `idx_loan_app` (`loan_application_id`),
  KEY `idx_mobile` (`reference_mobile`),
  CONSTRAINT `fk_reference_loan` FOREIGN KEY (`loan_application_id`) REFERENCES `tbl_loan_applications` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_reference_user` FOREIGN KEY (`user_id`) REFERENCES `tbl_users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB AUTO_INCREMENT=3 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP TABLE IF EXISTS `tbl_referrals`;
CREATE TABLE `tbl_referrals` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `referrer_id` int(10) unsigned NOT NULL,
  `referred_id` int(10) unsigned NOT NULL,
  `status` enum('pending','rewarded','expired') DEFAULT 'pending',
  `is_used` tinyint(1) DEFAULT 0,
  `discount_amount` decimal(10,2) DEFAULT 0.00,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_referrer` (`referrer_id`),
  KEY `idx_referred` (`referred_id`),
  CONSTRAINT `fk_referral_referred` FOREIGN KEY (`referred_id`) REFERENCES `tbl_users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_referral_referrer` FOREIGN KEY (`referrer_id`) REFERENCES `tbl_users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

DROP TABLE IF EXISTS `tbl_refresh_tokens`;
CREATE TABLE `tbl_refresh_tokens` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `user_id` int(10) unsigned DEFAULT NULL,
  `admin_id` int(10) unsigned DEFAULT NULL,
  `token` varchar(500) NOT NULL,
  `device_info` varchar(255) DEFAULT NULL,
  `ip_address` varchar(255) DEFAULT NULL,
  `is_revoked` tinyint(1) DEFAULT 0,
  `expires_at` datetime NOT NULL,
  `created_at` datetime DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_user_token` (`user_id`,`token`(100)),
  KEY `idx_admin_token` (`admin_id`,`token`(100)),
  KEY `idx_expires` (`expires_at`),
  CONSTRAINT `fk_refresh_user` FOREIGN KEY (`user_id`) REFERENCES `tbl_users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_refresh_admin` FOREIGN KEY (`admin_id`) REFERENCES `tbl_admins` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP TABLE IF EXISTS `tbl_repayments`;
CREATE TABLE `tbl_repayments` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `loan_application_id` int(10) unsigned NOT NULL,
  `emi_number` int(11) NOT NULL DEFAULT 1,
  `user_id` int(10) unsigned NOT NULL,
  `amount` decimal(12,2) NOT NULL,
  `principal_component` decimal(12,2) DEFAULT NULL,
  `interest_component` decimal(12,2) DEFAULT NULL,
  `penalty_component` decimal(12,2) DEFAULT NULL,
  `payment_mode` enum('upi','netbanking','debit_card','nach','manual') DEFAULT 'upi',
  `transaction_id` varchar(100) DEFAULT NULL,
  `payment_gateway` varchar(50) DEFAULT NULL,
  `gateway_response` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL,
  `status` enum('pending','under_review','paid','rejected') DEFAULT 'pending',
  `failure_reason` varchar(255) DEFAULT NULL,
  `paid_at` datetime DEFAULT NULL,
  `verified_at` datetime DEFAULT NULL,
  `verified_by` int(11) DEFAULT NULL,
  `rejection_reason` text DEFAULT NULL,
  `created_at` datetime DEFAULT current_timestamp(),
  `updated_at` datetime DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  `due_date` date DEFAULT NULL,
  `payment_date` datetime DEFAULT NULL,
  `utr_number` varchar(100) DEFAULT NULL,
  `screenshot_path` varchar(255) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_loan_app` (`loan_application_id`),
  KEY `idx_user_id` (`user_id`),
  KEY `idx_status` (`status`),
  KEY `idx_transaction` (`transaction_id`),
  CONSTRAINT `fk_repayment_loan` FOREIGN KEY (`loan_application_id`) REFERENCES `tbl_loan_applications` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_repayment_user` FOREIGN KEY (`user_id`) REFERENCES `tbl_users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP TABLE IF EXISTS `tbl_residence_proofs`;
CREATE TABLE `tbl_residence_proofs` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `user_id` int(10) unsigned NOT NULL,
  `loan_application_id` int(10) unsigned DEFAULT NULL,
  `document_type` enum('electricity_bill','gas_bill','water_bill','telephone_bill','rent_agreement','property_tax','bank_statement','passport','voter_id','driving_license','aadhaar_card','pan_card','other') NOT NULL,
  `document_url` varchar(500) NOT NULL,
  `file_format` varchar(100) DEFAULT NULL,
  `cloudinary_public_id` varchar(255) DEFAULT NULL,
  `document_password` varchar(255) DEFAULT NULL,
  `ocr_status` enum('pending','processing','success','failed') DEFAULT 'pending',
  `ocr_extracted_data` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL,
  `verification_status` enum('pending','verified','rejected') DEFAULT 'pending',
  `rejection_reason` varchar(255) DEFAULT NULL,
  `verified_by` int(10) unsigned DEFAULT NULL,
  `verified_at` datetime DEFAULT NULL,
  `created_at` datetime DEFAULT current_timestamp(),
  `updated_at` datetime DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_user_id` (`user_id`),
  KEY `idx_loan_app` (`loan_application_id`),
  KEY `idx_status` (`verification_status`),
  CONSTRAINT `fk_residence_loan` FOREIGN KEY (`loan_application_id`) REFERENCES `tbl_loan_applications` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_residence_user` FOREIGN KEY (`user_id`) REFERENCES `tbl_users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB AUTO_INCREMENT=5 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP TABLE IF EXISTS `tbl_risk_events`;
CREATE TABLE `tbl_risk_events` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `uuid` char(36) NOT NULL,
  `risk_type` enum('velocity_signup','velocity_login','velocity_loan','linkage_pan','linkage_bank','linkage_device','suspicious_ip','bre_failure') NOT NULL,
  `severity` enum('low','medium','high','critical') NOT NULL DEFAULT 'low',
  `user_id` int(11) DEFAULT NULL,
  `related_id` int(11) DEFAULT NULL,
  `identifier_type` enum('ip','device_id','pan','bank_account','mobile','email') NOT NULL,
  `identifier_value` varchar(255) NOT NULL,
  `details` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL CHECK (json_valid(`details`)),
  `is_blocked` tinyint(1) DEFAULT 0,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uuid` (`uuid`),
  KEY `idx_identifier` (`identifier_type`,`identifier_value`),
  KEY `idx_user_risk` (`user_id`),
  KEY `idx_created` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

DROP TABLE IF EXISTS `tbl_role_permissions`;
CREATE TABLE `tbl_role_permissions` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `role_id` int(11) NOT NULL,
  `permission_code` varchar(100) NOT NULL,
  `can_view` tinyint(1) DEFAULT 0,
  `can_edit` tinyint(1) DEFAULT 0,
  `can_create` tinyint(1) DEFAULT 0,
  `can_delete` tinyint(1) DEFAULT 0,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `unique_role_permission` (`role_id`,`permission_code`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

DROP TABLE IF EXISTS `tbl_role_status_access`;
CREATE TABLE `tbl_role_status_access` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `role_id` int(11) NOT NULL,
  `status_code` varchar(50) CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci NOT NULL,
  `can_view` tinyint(1) DEFAULT 1,
  `can_update` tinyint(1) DEFAULT 0,
  `next_statuses` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `unique_role_status` (`role_id`,`status_code`)
) ENGINE=InnoDB AUTO_INCREMENT=33 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Role Status Access Permissions
INSERT INTO `tbl_role_status_access` (`role_id`, `status_code`, `can_view`, `can_update`) VALUES
-- Telecaller (role_id=2)
(2, 'draft', 1, 1),
(2, 'submitted', 1, 1),
(2, 'pending_eligibility', 1, 1),
(2, 'pending_pd', 1, 1),
(2, 'video_declaration_pending', 1, 1),
(2, 'video_declaration_submitted', 1, 1),
(2, 'esign_pending', 1, 1),
(2, 'esign_completed', 1, 1),
(2, 'mandate_pending', 1, 1),
(2, 'payment_pending', 1, 1),
(2, 'disbursed', 1, 1),
(2, 'closed', 1, 0),
(2, 'rejected', 1, 0),
(2, 'defaulted', 1, 0),
-- Credit Manager (role_id=3)
(3, 'submitted', 1, 1),
(3, 'under_review', 1, 1),
(3, 'pending_eligibility', 1, 1),
(3, 'pending_pd', 1, 1),
(3, 'recommended', 1, 1),
(3, 'rejected', 1, 0),
(3, 'video_declaration_pending', 1, 0),
(3, 'video_declaration_submitted', 1, 0),
-- Underwriter (role_id=4)
(4, 'recommended', 1, 1),
(4, 'approved', 1, 1),
(4, 'rejected', 1, 1),
(4, 'offer_sent', 1, 1),
(4, 'offer_accepted', 1, 1),
(4, 'video_declaration_pending', 1, 0),
(4, 'video_declaration_submitted', 1, 0),
-- Operations (role_id=5)
(5, 'recommended', 1, 1),
(5, 'approved', 1, 1),
(5, 'offer_sent', 1, 1),
(5, 'offer_accepted', 1, 1),
(5, 'video_declaration_pending', 1, 1),
(5, 'video_declaration_submitted', 1, 1),
(5, 'video_declaration_rejected', 1, 1),
(5, 'esign_pending', 1, 1),
(5, 'esign_completed', 1, 1),
(5, 'mandate_pending', 1, 1),
(5, 'payment_pending', 1, 1),
(5, 'disbursed', 1, 1),
(5, 'closed', 1, 0),
(5, 'settled', 1, 0);


DROP TABLE IF EXISTS `tbl_roles`;
CREATE TABLE `tbl_roles` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `role_code` varchar(50) NOT NULL,
  `role_name` varchar(100) NOT NULL,
  `description` text DEFAULT NULL,
  `is_active` tinyint(1) DEFAULT 1,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `role_code` (`role_code`)
) ENGINE=InnoDB AUTO_INCREMENT=6 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;


INSERT INTO `tbl_roles` (`id`, `role_code`, `role_name`, `description`, `is_active`, `created_at`, `updated_at`) VALUES
(1, 'super_admin', 'Super Admin', 'Full system access - can manage all features and users', 1, '2026-02-01 12:12:15', '2026-02-01 12:12:15'),
(2, 'telecaller', 'Telecaller', 'Application intake and quality check', 1, '2026-02-01 12:12:15', '2026-02-01 12:12:15'),
(3, 'credit_manager', 'Credit Manager', 'Eligibility, verification, and personal discussion', 1, '2026-02-01 12:12:15', '2026-02-01 12:12:15'),
(4, 'underwriter', 'Underwriter / Approver', 'Loan approval decisions and offer generation', 1, '2026-02-01 12:12:15', '2026-02-01 12:12:15'),
(5, 'operations', 'Operations', 'After customer accepts — verify video, track e-sign & mandate, then disburse.', 1, '2026-02-01 12:12:15', '2026-02-01 12:12:15');


DROP TABLE IF EXISTS `tbl_salary_slips`;
CREATE TABLE `tbl_salary_slips` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `user_id` int(10) unsigned NOT NULL,
  `loan_application_id` int(10) unsigned DEFAULT NULL,
  `file_url` text NOT NULL,
  `file_format` varchar(100) DEFAULT NULL,
  `cloudinary_public_id` varchar(255) NOT NULL,
  `month_tag` varchar(50) DEFAULT NULL,
  `verification_status` enum('pending','verified','rejected') DEFAULT 'pending',
  `uploaded_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `user_id` (`user_id`),
  KEY `loan_application_id` (`loan_application_id`),
  CONSTRAINT `fk_salary_slip_loan` FOREIGN KEY (`loan_application_id`) REFERENCES `tbl_loan_applications` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_salary_slip_user` FOREIGN KEY (`user_id`) REFERENCES `tbl_users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB AUTO_INCREMENT=2 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP TABLE IF EXISTS `tbl_selfie_uploads`;
CREATE TABLE `tbl_selfie_uploads` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `user_id` int(10) unsigned NOT NULL,
  `selfie_url` varchar(500) NOT NULL,
  `file_format` varchar(100) DEFAULT NULL,
  `cloudinary_public_id` varchar(255) DEFAULT NULL,
  `verification_status` enum('pending','verified','rejected') DEFAULT 'pending',
  `face_match_score` decimal(5,2) DEFAULT NULL,
  `face_match_status` enum('pending','matched','not_matched','failed') DEFAULT 'pending',
  `liveness_check` tinyint(1) DEFAULT 0,
  `uploaded_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_user_id` (`user_id`),
  CONSTRAINT `fk_selfie_user` FOREIGN KEY (`user_id`) REFERENCES `tbl_users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB AUTO_INCREMENT=2 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP TABLE IF EXISTS `tbl_settings`;
CREATE TABLE `tbl_settings` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `setting_key` varchar(100) NOT NULL,
  `setting_value` varchar(500) NOT NULL,
  `setting_type` enum('string','number','boolean','json') DEFAULT 'string',
  `setting_group` varchar(50) DEFAULT 'general',
  `description` varchar(255) DEFAULT NULL,
  `is_public` tinyint(1) DEFAULT 0,
  `created_at` datetime DEFAULT current_timestamp(),
  `updated_at` datetime DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_setting_key` (`setting_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP TABLE IF EXISTS `tbl_user_activity_logs`;
CREATE TABLE `tbl_user_activity_logs` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `user_id` int(10) unsigned NOT NULL,
  `activity_type` enum('login','logout','api_call','failed_login','password_change','profile_update','register') NOT NULL,
  `endpoint` varchar(255) DEFAULT NULL,
  `method` varchar(10) DEFAULT NULL,
  `ip_address` varchar(45) NOT NULL,
  `user_agent` text DEFAULT NULL,
  `location` varchar(255) DEFAULT NULL,
  `status_code` int(11) DEFAULT NULL,
  `response_time` int(11) DEFAULT NULL COMMENT 'milliseconds',
  `created_at` datetime DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_user_id` (`user_id`),
  KEY `idx_activity_type` (`activity_type`),
  KEY `idx_created_at` (`created_at`),
  CONSTRAINT `fk_activity_user_id` FOREIGN KEY (`user_id`) REFERENCES `tbl_users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP TABLE IF EXISTS `tbl_user_profiles`;
CREATE TABLE `tbl_user_profiles` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `user_id` int(10) unsigned NOT NULL,
  `full_name` varchar(255) DEFAULT NULL,
  `current_address` text DEFAULT NULL,
  `pancard` varchar(10) DEFAULT NULL,
  `pancard_verified` tinyint(1) DEFAULT 0,
  `dob` date DEFAULT NULL,
  `gender` enum('male','female','other') DEFAULT NULL,
  `personal_email` varchar(255) DEFAULT NULL,
  `employment_type` enum('salaried','self_employed','business','professional','other') DEFAULT NULL,
  `company_name` varchar(255) DEFAULT NULL,
  `next_salary_date` date DEFAULT NULL,
  `net_monthly_income` decimal(12,2) DEFAULT NULL,
  `pincode` varchar(10) DEFAULT NULL,
  `city` varchar(100) DEFAULT NULL,
  `state` varchar(100) DEFAULT NULL,
  `address` text DEFAULT NULL,
  `eligibility_status` enum('not_checked','eligible','not_eligible','pending') DEFAULT 'not_checked',
  `eligibility_checked_at` datetime DEFAULT NULL,
  `max_loan_amount` decimal(12,2) DEFAULT NULL,
  `max_tenure_days` int(11) DEFAULT NULL,
  `profile_completion_percent` int(11) DEFAULT 0,
  `created_at` datetime DEFAULT current_timestamp(),
  `updated_at` datetime DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  `current_job_joining_date` date DEFAULT NULL COMMENT 'Date joined current company',
  `work_experience_start_date` date DEFAULT NULL COMMENT 'Date started working (first job)',
  `total_work_experience_months` int(11) DEFAULT NULL,
  `company_type` varchar(100) DEFAULT NULL,
  `salary_mode` varchar(20) DEFAULT 'BANK' COMMENT 'Salary credit mode',
  `personal_email_verified` tinyint(1) DEFAULT 0,
  `office_email_verified` tinyint(1) DEFAULT 0,
  `mobile` varchar(15) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_user_id` (`user_id`),
  KEY `idx_pancard` (`pancard`),
  KEY `idx_eligibility` (`eligibility_status`),
  KEY `idx_pincode` (`pincode`),
  CONSTRAINT `fk_profile_user` FOREIGN KEY (`user_id`) REFERENCES `tbl_users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB AUTO_INCREMENT=4 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP TABLE IF EXISTS `tbl_users`;
CREATE TABLE `tbl_users` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `uuid` varchar(36) NOT NULL,
  `mobile` varchar(15) DEFAULT NULL,
  `referral_code` varchar(10) DEFAULT NULL,
  `referred_by_code` varchar(10) DEFAULT NULL,
  `email` varchar(255) DEFAULT NULL,
  `role` enum('user','admin','super_admin') DEFAULT 'user',
  `status` enum('pending','active','blocked','suspended') DEFAULT 'pending',
  `is_mobile_verified` tinyint(1) DEFAULT 0,
  `is_email_verified` tinyint(1) DEFAULT 0,
  `two_factor_enabled` tinyint(1) DEFAULT 0,
  `two_factor_secret` varchar(255) DEFAULT NULL,
  `login_attempts` int(11) DEFAULT 0,
  `locked_until` datetime DEFAULT NULL,
  `last_login` datetime DEFAULT NULL,
  `created_at` datetime DEFAULT current_timestamp(),
  `updated_at` datetime DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_uuid` (`uuid`),
  UNIQUE KEY `uk_mobile` (`mobile`),
  UNIQUE KEY `referral_code` (`referral_code`),
  KEY `idx_email` (`email`),
  KEY `idx_status` (`status`),
  KEY `idx_role` (`role`),
  KEY `idx_last_login` (`last_login`),
  KEY `idx_user_status_login` (`status`,`last_login`)
) ENGINE=InnoDB AUTO_INCREMENT=4 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP TABLE IF EXISTS `tbl_video_declarations`;
CREATE TABLE `tbl_video_declarations` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `loan_application_id` int(10) unsigned NOT NULL,
  `user_id` int(10) unsigned NOT NULL,
  `video_url` varchar(1024) NOT NULL,
  `status` enum('submitted','verified','rejected') DEFAULT 'submitted',
  `rejection_comment` text DEFAULT NULL,
  `reviewed_by` int(10) unsigned DEFAULT NULL,
  `reviewed_at` datetime DEFAULT NULL,
  `uploaded_at` datetime DEFAULT current_timestamp(),
  `created_at` datetime DEFAULT current_timestamp(),
  `updated_at` datetime DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_video_app_id` (`loan_application_id`),
  KEY `idx_video_user_id` (`user_id`),
  KEY `idx_video_status` (`status`),
  KEY `reviewed_by` (`reviewed_by`),
  CONSTRAINT `fk_video_loan` FOREIGN KEY (`loan_application_id`) REFERENCES `tbl_loan_applications` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_video_reviewer` FOREIGN KEY (`reviewed_by`) REFERENCES `tbl_admins` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_video_user` FOREIGN KEY (`user_id`) REFERENCES `tbl_users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- --- Migration: 001_create_idempotency_keys.sql ---
-- Table already in base schema

-- --- Migration: 002_create_ledger_entries.sql ---
-- Table already in base schema

-- --- Migration: 003_create_event_stream.sql ---
-- Table already in base schema

SET FOREIGN_KEY_CHECKS=1;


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
