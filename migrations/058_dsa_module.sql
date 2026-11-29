-- Migration 058: DSA partner module (leads, hierarchy, commissions)

-- Admin hierarchy & partner codes
ALTER TABLE `tbl_admins`
  ADD COLUMN `parent_admin_id` INT UNSIGNED NULL AFTER `role_id`,
  ADD COLUMN `branch_id` INT UNSIGNED NULL AFTER `parent_admin_id`,
  ADD COLUMN `dsa_code` VARCHAR(32) NULL AFTER `branch_id`;

CREATE UNIQUE INDEX `idx_admins_dsa_code` ON `tbl_admins` (`dsa_code`);
CREATE INDEX `idx_admins_parent` ON `tbl_admins` (`parent_admin_id`);
CREATE INDEX `idx_admins_branch` ON `tbl_admins` (`branch_id`);

-- Loan attribution
ALTER TABLE `tbl_loan_applications`
  ADD COLUMN `source_channel` VARCHAR(32) NOT NULL DEFAULT 'direct' AFTER `application_type`,
  ADD COLUMN `dsa_lead_id` INT UNSIGNED NULL AFTER `source_channel`,
  ADD COLUMN `dsa_admin_id` INT UNSIGNED NULL AFTER `dsa_lead_id`,
  ADD COLUMN `branch_id` INT UNSIGNED NULL AFTER `dsa_admin_id`;

CREATE INDEX `idx_la_dsa_admin` ON `tbl_loan_applications` (`dsa_admin_id`, `application_status`);
CREATE INDEX `idx_la_dsa_lead` ON `tbl_loan_applications` (`dsa_lead_id`);
CREATE INDEX `idx_la_branch` ON `tbl_loan_applications` (`branch_id`);

-- DSA leads
CREATE TABLE IF NOT EXISTS `tbl_dsa_leads` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `lead_code` VARCHAR(24) NOT NULL,
  `dsa_admin_id` INT UNSIGNED NOT NULL,
  `sales_manager_id` INT UNSIGNED NULL,
  `branch_id` INT UNSIGNED NULL,
  `customer_mobile` VARCHAR(15) NOT NULL,
  `customer_name` VARCHAR(120) NULL,
  `city` VARCHAR(80) NULL,
  `intended_amount` DECIMAL(12,2) NULL,
  `notes` TEXT NULL,
  `status` VARCHAR(32) NOT NULL DEFAULT 'new',
  `rejection_reason` VARCHAR(255) NULL,
  `user_id` INT UNSIGNED NULL,
  `loan_application_id` INT UNSIGNED NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NULL ON UPDATE CURRENT_TIMESTAMP,
  `converted_at` DATETIME NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_dsa_lead_code` (`lead_code`),
  KEY `idx_dsa_leads_dsa_status` (`dsa_admin_id`, `status`, `created_at`),
  KEY `idx_dsa_leads_sm` (`sales_manager_id`),
  KEY `idx_dsa_leads_branch` (`branch_id`),
  KEY `idx_dsa_leads_mobile` (`customer_mobile`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS `tbl_dsa_lead_documents` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `lead_id` INT UNSIGNED NOT NULL,
  `document_type` VARCHAR(64) NOT NULL,
  `file_url` VARCHAR(512) NOT NULL,
  `file_format` VARCHAR(16) NULL,
  `uploaded_by` INT UNSIGNED NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_dsa_lead_docs_lead` (`lead_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS `tbl_dsa_lead_history` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `lead_id` INT UNSIGNED NOT NULL,
  `from_status` VARCHAR(32) NULL,
  `to_status` VARCHAR(32) NOT NULL,
  `remarks` VARCHAR(255) NULL,
  `changed_by` INT UNSIGNED NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_dsa_lead_hist_lead` (`lead_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS `tbl_commission_rules` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `role_type` VARCHAR(32) NOT NULL DEFAULT 'dsa',
  `product_id` INT UNSIGNED NULL,
  `trigger_status` VARCHAR(32) NOT NULL DEFAULT 'disbursed',
  `calc_type` VARCHAR(32) NOT NULL DEFAULT 'flat',
  `calc_value` DECIMAL(12,4) NOT NULL DEFAULT 0,
  `is_active` TINYINT(1) NOT NULL DEFAULT 1,
  `effective_from` DATE NULL,
  `effective_to` DATE NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_comm_rules_active` (`role_type`, `is_active`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS `tbl_commission_entries` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `application_id` INT UNSIGNED NOT NULL,
  `dsa_admin_id` INT UNSIGNED NOT NULL,
  `rule_id` INT UNSIGNED NULL,
  `base_amount` DECIMAL(14,2) NOT NULL DEFAULT 0,
  `commission_amount` DECIMAL(14,2) NOT NULL DEFAULT 0,
  `status` VARCHAR(32) NOT NULL DEFAULT 'accrued',
  `settlement_id` INT UNSIGNED NULL,
  `remarks` VARCHAR(255) NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NULL ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_comm_app_dsa` (`application_id`, `dsa_admin_id`),
  KEY `idx_comm_dsa_status` (`dsa_admin_id`, `status`),
  KEY `idx_comm_settlement` (`settlement_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS `tbl_dsa_settlements` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `settlement_code` VARCHAR(24) NOT NULL,
  `branch_id` INT UNSIGNED NULL,
  `period_month` CHAR(7) NOT NULL,
  `total_amount` DECIMAL(14,2) NOT NULL DEFAULT 0,
  `status` VARCHAR(32) NOT NULL DEFAULT 'draft',
  `created_by` INT UNSIGNED NULL,
  `approved_by` INT UNSIGNED NULL,
  `approved_at` DATETIME NULL,
  `paid_at` DATETIME NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_settlement_code` (`settlement_code`),
  KEY `idx_settlement_period` (`period_month`, `status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Default DSA commission: flat ₹500 on disburse (adjust in admin later)
INSERT INTO `tbl_commission_rules` (`role_type`, `trigger_status`, `calc_type`, `calc_value`, `is_active`)
SELECT 'dsa', 'disbursed', 'flat', 500.0000, 1
FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM `tbl_commission_rules` WHERE `role_type` = 'dsa' AND `calc_type` = 'flat' LIMIT 1);

-- Partner roles (skip if role_code exists)
INSERT INTO `tbl_roles` (`role_code`, `role_name`, `description`, `is_active`)
SELECT 'dsa', 'DSA', 'Direct selling agent — brings leads', 1 FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM `tbl_roles` WHERE `role_code` = 'dsa');

INSERT INTO `tbl_roles` (`role_code`, `role_name`, `description`, `is_active`)
SELECT 'sales_manager', 'Sales Manager', 'Manages DSA team', 1 FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM `tbl_roles` WHERE `role_code` = 'sales_manager');

INSERT INTO `tbl_roles` (`role_code`, `role_name`, `description`, `is_active`)
SELECT 'branch_manager', 'Branch Manager', 'Branch oversight', 1 FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM `tbl_roles` WHERE `role_code` = 'branch_manager');

INSERT INTO `tbl_roles` (`role_code`, `role_name`, `description`, `is_active`)
SELECT 'relationship_manager', 'Relationship Manager', 'Repeat / portfolio customers', 1 FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM `tbl_roles` WHERE `role_code` = 'relationship_manager');
