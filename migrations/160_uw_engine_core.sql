-- Payday underwriting engine. Rules, policy, immutable bureau/AA snapshots, decisions.
-- Idempotent. Splitter-safe (no DELIMITER).

CREATE TABLE IF NOT EXISTS `tbl_uw_rule_sets` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `code` VARCHAR(64) NOT NULL,
  `version` INT UNSIGNED NOT NULL,
  `name` VARCHAR(128) NOT NULL,
  `product_code` VARCHAR(64) NOT NULL DEFAULT 'SALARY_ADVANCE',
  `status` ENUM('DRAFT','SHADOW','ACTIVE','RETIRED') NOT NULL DEFAULT 'DRAFT',
  `band_cutoffs` JSON NOT NULL,
  `parent_id` BIGINT UNSIGNED NULL,
  `created_by` INT UNSIGNED NULL,
  `approved_by` INT UNSIGNED NULL,
  `promoted_at` DATETIME NULL,
  `notes` VARCHAR(512) NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_uw_rule_set_code_version` (`code`, `version`),
  KEY `idx_uw_rule_sets_status_product` (`product_code`, `status`),
  KEY `idx_uw_rule_sets_parent` (`parent_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `tbl_uw_rules` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `rule_set_id` BIGINT UNSIGNED NOT NULL,
  `stage` ENUM('knockout','score','refer') NOT NULL,
  `code` VARCHAR(64) NOT NULL,
  `logic_json` JSON NOT NULL,
  `points` INT NULL,
  `reason_code` VARCHAR(64) NULL,
  `priority` INT NOT NULL DEFAULT 100,
  `is_active` TINYINT(1) NOT NULL DEFAULT 1,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_uw_rules_set_code` (`rule_set_id`, `code`),
  KEY `idx_uw_rules_set_stage` (`rule_set_id`, `stage`, `priority`),
  CONSTRAINT `fk_uw_rules_set` FOREIGN KEY (`rule_set_id`) REFERENCES `tbl_uw_rule_sets` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `tbl_uw_policy_matrix` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `rule_set_id` BIGINT UNSIGNED NOT NULL,
  `band` CHAR(1) NOT NULL,
  `employment_type` VARCHAR(32) NOT NULL DEFAULT 'any',
  `pct_of_salary` DECIMAL(8,4) NOT NULL,
  `max_total_obligation_pct` DECIMAL(8,4) NOT NULL,
  `product_max` DECIMAL(12,2) NOT NULL,
  `product_min` DECIMAL(12,2) NOT NULL,
  `min_ticket` DECIMAL(12,2) NOT NULL,
  `max_ticket` DECIMAL(12,2) NOT NULL,
  `limit_step` DECIMAL(12,2) NOT NULL,
  `daily_interest_pct` DECIMAL(8,4) NOT NULL,
  `processing_fee_pct` DECIMAL(8,4) NOT NULL,
  `balance_multiplier` DECIMAL(8,4) NULL,
  `ntc_cap` DECIMAL(12,2) NULL,
  `aa_max_age_days` INT NOT NULL,
  `bureau_max_age_days` INT NOT NULL,
  `min_tenure_days` INT NOT NULL,
  `max_tenure_days` INT NOT NULL,
  `fee_in_burden` TINYINT(1) NOT NULL DEFAULT 1,
  `params` JSON NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_uw_policy_band_emp` (`rule_set_id`, `band`, `employment_type`),
  KEY `idx_uw_policy_rule_set` (`rule_set_id`),
  CONSTRAINT `fk_uw_policy_set` FOREIGN KEY (`rule_set_id`) REFERENCES `tbl_uw_rule_sets` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `tbl_uw_limit_ladder` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `rule_set_id` BIGINT UNSIGNED NOT NULL,
  `completed_loans` INT UNSIGNED NOT NULL,
  `max_limit` DECIMAL(12,2) NOT NULL,
  `is_open_ended` TINYINT(1) NOT NULL DEFAULT 0,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_uw_ladder_step` (`rule_set_id`, `completed_loans`),
  KEY `idx_uw_ladder_rule_set` (`rule_set_id`),
  CONSTRAINT `fk_uw_ladder_set` FOREIGN KEY (`rule_set_id`) REFERENCES `tbl_uw_rule_sets` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `tbl_uw_reason_codes` (
  `code` VARCHAR(64) NOT NULL,
  `severity` ENUM('knockout','refer','info','capacity') NOT NULL,
  `customer_text` VARCHAR(255) NOT NULL,
  `internal_text` VARCHAR(255) NOT NULL,
  `sort_weight` INT NOT NULL DEFAULT 100,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`code`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `tbl_uw_bureau_snapshots` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `loan_application_id` INT UNSIGNED NOT NULL,
  `user_id` INT UNSIGNED NOT NULL,
  `source_row_id` BIGINT UNSIGNED NULL,
  `sha256` CHAR(64) NOT NULL,
  `raw_payload` LONGTEXT NOT NULL,
  `provider` VARCHAR(32) NULL,
  `result_code` VARCHAR(16) NULL,
  `fetched_at` DATETIME NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_uw_bureau_snap_hash` (`loan_application_id`, `sha256`),
  KEY `idx_uw_bureau_snap_app` (`loan_application_id`),
  CONSTRAINT `fk_uw_bureau_snap_app` FOREIGN KEY (`loan_application_id`) REFERENCES `tbl_loan_applications` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `tbl_uw_aa_snapshots` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `loan_application_id` INT UNSIGNED NOT NULL,
  `user_id` INT UNSIGNED NOT NULL,
  `source_row_id` BIGINT UNSIGNED NULL,
  `sha256` CHAR(64) NOT NULL,
  `raw_payload` LONGTEXT NOT NULL,
  `provider` VARCHAR(32) NULL,
  `fetched_at` DATETIME NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_uw_aa_snap_hash` (`loan_application_id`, `sha256`),
  KEY `idx_uw_aa_snap_app` (`loan_application_id`),
  CONSTRAINT `fk_uw_aa_snap_app` FOREIGN KEY (`loan_application_id`) REFERENCES `tbl_loan_applications` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `tbl_uw_decisions` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `loan_application_id` INT UNSIGNED NOT NULL,
  `user_id` INT UNSIGNED NULL,
  `rule_set_id` BIGINT UNSIGNED NOT NULL,
  `rule_set_version` INT UNSIGNED NOT NULL,
  `mode` ENUM('ACTIVE','SHADOW') NOT NULL,
  `attempt_no` INT UNSIGNED NOT NULL DEFAULT 1,
  `parent_decision_id` BIGINT UNSIGNED NULL,
  `input_hash` CHAR(64) NOT NULL,
  `bureau_snapshot_id` BIGINT UNSIGNED NULL,
  `aa_snapshot_id` BIGINT UNSIGNED NULL,
  `features_json` LONGTEXT NOT NULL,
  `score` INT NULL,
  `band` CHAR(1) NULL,
  `nmi` DECIMAL(12,2) NULL,
  `salary_credit_amt` DECIMAL(12,2) NULL,
  `tenure_days` INT NULL,
  `caps_json` LONGTEXT NULL,
  `sanction_limit` DECIMAL(12,2) NULL,
  `binding_constraint` VARCHAR(64) NULL,
  `requested_amount` DECIMAL(12,2) NULL,
  `roi_per_day_pct` DECIMAL(8,4) NULL,
  `processing_fee_pct` DECIMAL(8,4) NULL,
  `processing_fee_amt` DECIMAL(12,2) NULL,
  `outcome` ENUM('APPROVE','APPROVE_REDUCED','REFER','DECLINE') NOT NULL,
  `reason_codes_json` LONGTEXT NOT NULL,
  `trace_json` LONGTEXT NOT NULL,
  `data_status` VARCHAR(32) NULL,
  `refresh_reason` VARCHAR(255) NULL,
  `created_by` INT UNSIGNED NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_uw_decision_attempt` (`loan_application_id`, `rule_set_id`, `mode`, `attempt_no`),
  KEY `idx_uw_decisions_app` (`loan_application_id`),
  KEY `idx_uw_decisions_rule_set` (`rule_set_id`),
  KEY `idx_uw_decisions_parent` (`parent_decision_id`),
  CONSTRAINT `fk_uw_decisions_app` FOREIGN KEY (`loan_application_id`) REFERENCES `tbl_loan_applications` (`id`),
  CONSTRAINT `fk_uw_decisions_set` FOREIGN KEY (`rule_set_id`) REFERENCES `tbl_uw_rule_sets` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `tbl_uw_decision_overrides` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `decision_id` BIGINT UNSIGNED NOT NULL,
  `overridden_by` INT UNSIGNED NOT NULL,
  `previous_outcome` VARCHAR(32) NOT NULL,
  `new_outcome` VARCHAR(32) NOT NULL,
  `previous_limit` DECIMAL(12,2) NULL,
  `new_limit` DECIMAL(12,2) NULL,
  `reason` VARCHAR(512) NOT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_uw_overrides_decision` (`decision_id`),
  CONSTRAINT `fk_uw_overrides_decision` FOREIGN KEY (`decision_id`) REFERENCES `tbl_uw_decisions` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `tbl_uw_override_authority` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `role_code` VARCHAR(64) NOT NULL,
  `max_limit` DECIMAL(12,2) NOT NULL,
  `allowed_outcomes` JSON NOT NULL,
  `can_increase` TINYINT(1) NOT NULL DEFAULT 0,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_uw_override_role` (`role_code`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
