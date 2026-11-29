-- BRE foundation upgrade
-- Adds field master, policies, policy versions/mapping, and simulation storage.

CREATE TABLE IF NOT EXISTS `tbl_bre_fields_master` (
  `id` int NOT NULL AUTO_INCREMENT,
  `field_key` varchar(100) NOT NULL,
  `field_label` varchar(150) NOT NULL,
  `field_type` enum('string','number','boolean','array','date','json') NOT NULL DEFAULT 'string',
  `field_category` varchar(100) NOT NULL DEFAULT 'General',
  `allowed_operators` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL,
  `allowed_values` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL,
  `help_text` text COLLATE utf8mb4_general_ci,
  `source_table` varchar(100) DEFAULT NULL,
  `source_column` varchar(100) DEFAULT NULL,
  `is_active` tinyint(1) NOT NULL DEFAULT '1',
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_field_key` (`field_key`),
  KEY `idx_field_category` (`field_category`),
  KEY `idx_field_active` (`is_active`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

INSERT INTO `tbl_bre_fields_master`
(`field_key`,`field_label`,`field_type`,`field_category`,`allowed_operators`,`allowed_values`,`help_text`,`source_table`,`source_column`,`is_active`)
VALUES
('applicant_age','Applicant Age','number','Applicant Details','["=","!=","<",">","<=",">=","BETWEEN"]',NULL,'Age in completed years.','tbl_user_profiles','dob',1),
('net_monthly_income','Net Monthly Income','number','Income','["=","!=","<",">","<=",">=","BETWEEN"]',NULL,'Monthly income after deductions.','tbl_user_profiles','net_monthly_income',1),
('cibil_score','CIBIL Score','number','Credit','["=","!=","<",">","<=",">=","BETWEEN"]',NULL,'Latest bureau score.','tbl_cibil_reports','cibil_score',1),
('cibil_overdue_amount','CIBIL Overdue Amount','number','Credit','["=","!=","<",">","<=",">=","BETWEEN"]',NULL,'Total overdue amount from bureau report.','tbl_cibil_reports','total_overdue_amount',1),
('salary_mode','Salary Credit Mode','string','Income','["=","!=","IN","NOT_IN"]','["BANK","CASH","CHEQUE"]','How salary is credited.','tbl_user_profiles','salary_mode',1),
('employment_type','Employment Type','string','Employment','["=","!=","IN","NOT_IN"]',NULL,'Primary employment type.','tbl_user_profiles','employment_type',1),
('current_job_vintage_months','Current Job Vintage (Months)','number','Employment','["=","!=","<",">","<=",">=","BETWEEN"]',NULL,'Months in current company.',NULL,NULL,1),
('total_experience_years','Total Experience (Years)','number','Employment','["=","!=","<",">","<=",">=","BETWEEN"]',NULL,'Total work experience in years.',NULL,NULL,1),
('company_type','Company Type','string','Employment','["=","!=","IN","NOT_IN"]',NULL,'Employer entity type.','tbl_user_profiles','company_type',1),
('city','City','string','Location','["=","!=","IN","NOT_IN","CONTAINS"]',NULL,'Applicant city.','tbl_user_profiles','city',1),
('state','State','string','Location','["=","!=","IN","NOT_IN","CONTAINS"]',NULL,'Applicant state.','tbl_user_profiles','state',1),
('pincode','Pincode','string','Location','["=","!=","IN","NOT_IN"]',NULL,'Applicant pincode.','tbl_user_profiles','pincode',1),
('is_pincode_blacklisted','Is Pincode Blacklisted','boolean','Location','["=","!="]','["true","false"]','Whether the pincode is blocked.',NULL,NULL,1),
('is_city_serviceable','Is City Serviceable','boolean','Location','["=","!="]','["true","false"]','Whether loans are available in the city.',NULL,NULL,1),
('is_pincode_serviceable','Is Pincode Serviceable','boolean','Location','["=","!="]','["true","false"]','Whether loans are available in the pincode.',NULL,NULL,1),
('mobile_verified','Mobile Verified','boolean','Verification','["=","!="]','["true","false"]','Whether mobile OTP verification is complete.',NULL,NULL,1),
('personal_email_verified','Personal Email Verified','boolean','Verification','["=","!="]','["true","false"]','Whether personal email is verified.','tbl_user_profiles','personal_email_verified',1),
('office_email_verified','Office Email Verified','boolean','Verification','["=","!="]','["true","false"]','Whether office email is verified.','tbl_user_profiles','office_email_verified',1),
('active_loans_count','Active Loans Count','number','Risk','["=","!=","<",">","<=",">=","BETWEEN"]',NULL,'Number of currently active loans.',NULL,NULL,1),
('has_previous_default','Has Previous Default','boolean','Risk','["=","!="]','["true","false"]','Whether the customer has previous default history.',NULL,NULL,1)
ON DUPLICATE KEY UPDATE
  `field_label` = VALUES(`field_label`),
  `field_type` = VALUES(`field_type`),
  `field_category` = VALUES(`field_category`),
  `allowed_operators` = VALUES(`allowed_operators`),
  `allowed_values` = VALUES(`allowed_values`),
  `help_text` = VALUES(`help_text`),
  `source_table` = VALUES(`source_table`),
  `source_column` = VALUES(`source_column`),
  `is_active` = VALUES(`is_active`);

CREATE TABLE IF NOT EXISTS `tbl_bre_policies` (
  `id` int NOT NULL AUTO_INCREMENT,
  `policy_code` varchar(100) NOT NULL,
  `policy_name` varchar(150) NOT NULL,
  `policy_description` text COLLATE utf8mb4_general_ci,
  `rule_type` varchar(50) DEFAULT NULL,
  `status` enum('draft','published','archived') NOT NULL DEFAULT 'draft',
  `version_no` int NOT NULL DEFAULT '1',
  `is_default` tinyint(1) NOT NULL DEFAULT '0',
  `is_active` tinyint(1) NOT NULL DEFAULT '1',
  `created_by` int DEFAULT NULL,
  `updated_by` int DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_policy_code_version` (`policy_code`,`version_no`),
  KEY `idx_policy_status` (`status`),
  KEY `idx_policy_default` (`is_default`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE IF NOT EXISTS `tbl_bre_policy_rules` (
  `id` int NOT NULL AUTO_INCREMENT,
  `policy_id` int NOT NULL,
  `rule_id` int NOT NULL,
  `priority_override` int DEFAULT NULL,
  `is_active` tinyint(1) NOT NULL DEFAULT '1',
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_policy_rule` (`policy_id`,`rule_id`),
  KEY `idx_policy_rule_policy` (`policy_id`),
  KEY `idx_policy_rule_rule` (`rule_id`),
  CONSTRAINT `fk_bre_policy_rules_policy` FOREIGN KEY (`policy_id`) REFERENCES `tbl_bre_policies` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_bre_policy_rules_rule` FOREIGN KEY (`rule_id`) REFERENCES `tbl_bre_rules` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE IF NOT EXISTS `tbl_bre_rule_versions` (
  `id` int NOT NULL AUTO_INCREMENT,
  `rule_id` int NOT NULL,
  `version_no` int NOT NULL DEFAULT '1',
  `snapshot` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  `change_summary` text COLLATE utf8mb4_general_ci,
  `created_by` int DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_rule_version` (`rule_id`,`version_no`),
  KEY `idx_rule_versions_rule` (`rule_id`),
  CONSTRAINT `fk_bre_rule_versions_rule` FOREIGN KEY (`rule_id`) REFERENCES `tbl_bre_rules` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE IF NOT EXISTS `tbl_bre_simulations` (
  `id` int NOT NULL AUTO_INCREMENT,
  `policy_id` int DEFAULT NULL,
  `rule_type` varchar(50) DEFAULT NULL,
  `input_payload` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  `overall_decision` varchar(50) DEFAULT NULL,
  `approval_score` decimal(5,2) DEFAULT NULL,
  `risk_score` decimal(5,2) DEFAULT NULL,
  `evaluation_results` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin,
  `created_by` int DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_bre_simulations_policy` (`policy_id`),
  KEY `idx_bre_simulations_created_at` (`created_at`),
  CONSTRAINT `fk_bre_simulations_policy` FOREIGN KEY (`policy_id`) REFERENCES `tbl_bre_policies` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

INSERT INTO `tbl_bre_policies`
(`policy_code`,`policy_name`,`policy_description`,`rule_type`,`status`,`version_no`,`is_default`,`is_active`,`created_by`,`updated_by`)
SELECT 'DEFAULT_ELIGIBILITY','Default Eligibility Policy','Initial migrated policy covering all active BRE rules.','eligibility','published',1,1,1,1,1
WHERE NOT EXISTS (
  SELECT 1 FROM `tbl_bre_policies` WHERE `policy_code` = 'DEFAULT_ELIGIBILITY' AND `version_no` = 1
);

INSERT INTO `tbl_bre_policy_rules` (`policy_id`,`rule_id`,`priority_override`,`is_active`)
SELECT p.id, r.id, NULL, r.is_active
FROM `tbl_bre_policies` p
JOIN `tbl_bre_rules` r
  ON 1 = 1
WHERE p.policy_code = 'DEFAULT_ELIGIBILITY'
  AND p.version_no = 1
  AND NOT EXISTS (
    SELECT 1
    FROM `tbl_bre_policy_rules` pr
    WHERE pr.policy_id = p.id
      AND pr.rule_id = r.id
  );
