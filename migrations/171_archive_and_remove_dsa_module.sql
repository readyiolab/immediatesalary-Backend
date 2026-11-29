-- Archive DSA-owned records before removing the live module and its attribution fields.
CREATE TABLE IF NOT EXISTS `archive_dsa_leads` LIKE `tbl_dsa_leads`;
INSERT IGNORE INTO `archive_dsa_leads` SELECT * FROM `tbl_dsa_leads`;

CREATE TABLE IF NOT EXISTS `archive_dsa_lead_documents` LIKE `tbl_dsa_lead_documents`;
INSERT IGNORE INTO `archive_dsa_lead_documents` SELECT * FROM `tbl_dsa_lead_documents`;

CREATE TABLE IF NOT EXISTS `archive_dsa_lead_history` LIKE `tbl_dsa_lead_history`;
INSERT IGNORE INTO `archive_dsa_lead_history` SELECT * FROM `tbl_dsa_lead_history`;

CREATE TABLE IF NOT EXISTS `archive_dsa_commission_rules` LIKE `tbl_commission_rules`;
INSERT IGNORE INTO `archive_dsa_commission_rules` SELECT * FROM `tbl_commission_rules`;

CREATE TABLE IF NOT EXISTS `archive_dsa_commission_entries` LIKE `tbl_commission_entries`;
INSERT IGNORE INTO `archive_dsa_commission_entries` SELECT * FROM `tbl_commission_entries`;

CREATE TABLE IF NOT EXISTS `archive_dsa_settlements` LIKE `tbl_dsa_settlements`;
INSERT IGNORE INTO `archive_dsa_settlements` SELECT * FROM `tbl_dsa_settlements`;

CREATE TABLE IF NOT EXISTS `archive_dsa_roles` LIKE `tbl_roles`;
INSERT IGNORE INTO `archive_dsa_roles`
SELECT * FROM `tbl_roles`
WHERE `role_code` IN ('dsa', 'sales_manager', 'branch_manager', 'relationship_manager', 'dsa_partner');

CREATE TABLE IF NOT EXISTS `archive_dsa_role_permissions` LIKE `tbl_role_permissions`;
INSERT IGNORE INTO `archive_dsa_role_permissions`
SELECT p.*
FROM `tbl_role_permissions` p
LEFT JOIN `tbl_roles` r ON r.id = p.role_id
WHERE r.role_code IN ('dsa', 'sales_manager', 'branch_manager', 'relationship_manager', 'dsa_partner')
   OR p.permission_code LIKE 'dsa.%';

CREATE TABLE IF NOT EXISTS `archive_dsa_role_status_access` LIKE `tbl_role_status_access`;
INSERT IGNORE INTO `archive_dsa_role_status_access`
SELECT a.*
FROM `tbl_role_status_access` a
JOIN `tbl_roles` r ON r.id = a.role_id
WHERE r.role_code IN ('dsa', 'sales_manager', 'branch_manager', 'relationship_manager', 'dsa_partner');

CREATE TABLE IF NOT EXISTS `archive_dsa_role_2fa_policies` LIKE `tbl_role_2fa_policies`;
INSERT IGNORE INTO `archive_dsa_role_2fa_policies`
SELECT p.*
FROM `tbl_role_2fa_policies` p
JOIN `tbl_roles` r ON r.id = p.role_id
WHERE r.role_code IN ('dsa', 'sales_manager', 'branch_manager', 'relationship_manager', 'dsa_partner');

CREATE TABLE IF NOT EXISTS `archive_dsa_admin_permissions` LIKE `tbl_admin_permissions`;
INSERT IGNORE INTO `archive_dsa_admin_permissions`
SELECT p.*
FROM `tbl_admin_permissions` p
LEFT JOIN `tbl_admins` a ON a.id = p.admin_id
LEFT JOIN `tbl_roles` r ON r.id = a.role_id
WHERE r.role_code IN ('dsa', 'sales_manager', 'branch_manager', 'relationship_manager', 'dsa_partner')
   OR p.permission_code LIKE 'dsa.%';

CREATE TABLE IF NOT EXISTS `archive_dsa_admin_attribution` (
  `admin_id` INT UNSIGNED NOT NULL,
  `role_id` INT UNSIGNED NULL,
  `role_code` VARCHAR(64) NULL,
  `admin_status` VARCHAR(32) NULL,
  `parent_admin_id` INT UNSIGNED NULL,
  `branch_id` INT UNSIGNED NULL,
  `dsa_code` VARCHAR(32) NULL,
  `archived_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`admin_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
INSERT IGNORE INTO `archive_dsa_admin_attribution`
  (`admin_id`, `role_id`, `role_code`, `admin_status`, `parent_admin_id`, `branch_id`, `dsa_code`)
SELECT a.id, a.role_id, COALESCE(r.role_code, a.role), a.status,
       a.parent_admin_id, a.branch_id, a.dsa_code
FROM `tbl_admins` a
LEFT JOIN `tbl_roles` r ON r.id = a.role_id
WHERE COALESCE(r.role_code, a.role) IN
  ('dsa', 'sales_manager', 'branch_manager', 'relationship_manager', 'dsa_partner')
   OR a.branch_id IS NOT NULL OR a.dsa_code IS NOT NULL;

CREATE TABLE IF NOT EXISTS `archive_dsa_loan_attribution` (
  `application_id` INT UNSIGNED NOT NULL,
  `source_channel` VARCHAR(32) NOT NULL,
  `dsa_lead_id` INT UNSIGNED NULL,
  `dsa_admin_id` INT UNSIGNED NULL,
  `branch_id` INT UNSIGNED NULL,
  `archived_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`application_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
INSERT IGNORE INTO `archive_dsa_loan_attribution`
  (`application_id`, `source_channel`, `dsa_lead_id`, `dsa_admin_id`, `branch_id`)
SELECT id, source_channel, dsa_lead_id, dsa_admin_id, branch_id
FROM `tbl_loan_applications`;

CREATE TABLE IF NOT EXISTS `archive_dsa_branches` LIKE `tbl_branches`;
INSERT IGNORE INTO `archive_dsa_branches` SELECT * FROM `tbl_branches`;

UPDATE `tbl_admins` a
LEFT JOIN `tbl_roles` r ON r.id = a.role_id
SET a.status = 'inactive'
WHERE COALESCE(r.role_code, a.role) IN
  ('dsa', 'sales_manager', 'branch_manager', 'relationship_manager', 'dsa_partner');

UPDATE `tbl_admin_sessions`
SET `revoked_at` = COALESCE(`revoked_at`, NOW()),
    `revoke_reason` = 'role_retired'
WHERE `revoked_at` IS NULL
  AND (
    `role_code` IN ('dsa', 'sales_manager', 'branch_manager', 'relationship_manager', 'dsa_partner')
    OR `admin_id` IN (
      SELECT a.id
      FROM `tbl_admins` a
      LEFT JOIN `tbl_roles` r ON r.id = a.role_id
      WHERE COALESCE(r.role_code, a.role) IN
        ('dsa', 'sales_manager', 'branch_manager', 'relationship_manager', 'dsa_partner')
    )
  );

DELETE p FROM `tbl_admin_permissions` p
LEFT JOIN `tbl_admins` a ON a.id = p.admin_id
LEFT JOIN `tbl_roles` r ON r.id = a.role_id
WHERE r.role_code IN ('dsa', 'sales_manager', 'branch_manager', 'relationship_manager', 'dsa_partner')
   OR p.permission_code LIKE 'dsa.%';

DELETE p FROM `tbl_role_permissions` p
LEFT JOIN `tbl_roles` r ON r.id = p.role_id
WHERE r.role_code IN ('dsa', 'sales_manager', 'branch_manager', 'relationship_manager', 'dsa_partner')
   OR p.permission_code LIKE 'dsa.%';

DELETE p FROM `tbl_role_status_access` p
JOIN `tbl_roles` r ON r.id = p.role_id
WHERE r.role_code IN ('dsa', 'sales_manager', 'branch_manager', 'relationship_manager', 'dsa_partner');

DELETE p FROM `tbl_role_2fa_policies` p
JOIN `tbl_roles` r ON r.id = p.role_id
WHERE r.role_code IN ('dsa', 'sales_manager', 'branch_manager', 'relationship_manager', 'dsa_partner');

UPDATE `tbl_roles`
SET `is_active` = 0
WHERE `role_code` IN ('dsa', 'sales_manager', 'branch_manager', 'relationship_manager', 'dsa_partner');

SET @db_name = DATABASE();
SET @stmt = IF(
  (SELECT COUNT(*) FROM information_schema.statistics
   WHERE table_schema = @db_name AND table_name = 'tbl_admins' AND index_name = 'idx_admins_dsa_code') > 0,
  'DROP INDEX idx_admins_dsa_code ON tbl_admins',
  'SELECT 1'
);
PREPARE dsa_stmt FROM @stmt;
EXECUTE dsa_stmt;
DEALLOCATE PREPARE dsa_stmt;

SET @stmt = IF(
  (SELECT COUNT(*) FROM information_schema.statistics
   WHERE table_schema = @db_name AND table_name = 'tbl_admins' AND index_name = 'idx_admins_branch') > 0,
  'DROP INDEX idx_admins_branch ON tbl_admins',
  'SELECT 1'
);
PREPARE dsa_stmt FROM @stmt;
EXECUTE dsa_stmt;
DEALLOCATE PREPARE dsa_stmt;

SET @stmt = IF(
  (SELECT COUNT(*) FROM information_schema.statistics
   WHERE table_schema = @db_name AND table_name = 'tbl_admins' AND index_name = 'idx_admins_branch_status') > 0,
  'DROP INDEX idx_admins_branch_status ON tbl_admins',
  'SELECT 1'
);
PREPARE dsa_stmt FROM @stmt;
EXECUTE dsa_stmt;
DEALLOCATE PREPARE dsa_stmt;

SET @stmt = IF(
  (SELECT COUNT(*) FROM information_schema.statistics
   WHERE table_schema = @db_name AND table_name = 'tbl_loan_applications' AND index_name = 'idx_la_dsa_admin') > 0,
  'DROP INDEX idx_la_dsa_admin ON tbl_loan_applications',
  'SELECT 1'
);
PREPARE dsa_stmt FROM @stmt;
EXECUTE dsa_stmt;
DEALLOCATE PREPARE dsa_stmt;

SET @stmt = IF(
  (SELECT COUNT(*) FROM information_schema.statistics
   WHERE table_schema = @db_name AND table_name = 'tbl_loan_applications' AND index_name = 'idx_la_dsa_lead') > 0,
  'DROP INDEX idx_la_dsa_lead ON tbl_loan_applications',
  'SELECT 1'
);
PREPARE dsa_stmt FROM @stmt;
EXECUTE dsa_stmt;
DEALLOCATE PREPARE dsa_stmt;

SET @stmt = IF(
  (SELECT COUNT(*) FROM information_schema.statistics
   WHERE table_schema = @db_name AND table_name = 'tbl_loan_applications' AND index_name = 'idx_la_branch') > 0,
  'DROP INDEX idx_la_branch ON tbl_loan_applications',
  'SELECT 1'
);
PREPARE dsa_stmt FROM @stmt;
EXECUTE dsa_stmt;
DEALLOCATE PREPARE dsa_stmt;

SET @stmt = IF(
  (SELECT COUNT(*) FROM information_schema.columns
   WHERE table_schema = @db_name AND table_name = 'tbl_admins' AND column_name = 'branch_id') > 0,
  'ALTER TABLE tbl_admins DROP COLUMN branch_id',
  'SELECT 1'
);
PREPARE dsa_stmt FROM @stmt;
EXECUTE dsa_stmt;
DEALLOCATE PREPARE dsa_stmt;

SET @stmt = IF(
  (SELECT COUNT(*) FROM information_schema.columns
   WHERE table_schema = @db_name AND table_name = 'tbl_admins' AND column_name = 'dsa_code') > 0,
  'ALTER TABLE tbl_admins DROP COLUMN dsa_code',
  'SELECT 1'
);
PREPARE dsa_stmt FROM @stmt;
EXECUTE dsa_stmt;
DEALLOCATE PREPARE dsa_stmt;

SET @stmt = IF(
  (SELECT COUNT(*) FROM information_schema.columns
   WHERE table_schema = @db_name AND table_name = 'tbl_loan_applications' AND column_name = 'source_channel') > 0,
  'ALTER TABLE tbl_loan_applications DROP COLUMN source_channel',
  'SELECT 1'
);
PREPARE dsa_stmt FROM @stmt;
EXECUTE dsa_stmt;
DEALLOCATE PREPARE dsa_stmt;

SET @stmt = IF(
  (SELECT COUNT(*) FROM information_schema.columns
   WHERE table_schema = @db_name AND table_name = 'tbl_loan_applications' AND column_name = 'dsa_lead_id') > 0,
  'ALTER TABLE tbl_loan_applications DROP COLUMN dsa_lead_id',
  'SELECT 1'
);
PREPARE dsa_stmt FROM @stmt;
EXECUTE dsa_stmt;
DEALLOCATE PREPARE dsa_stmt;

SET @stmt = IF(
  (SELECT COUNT(*) FROM information_schema.columns
   WHERE table_schema = @db_name AND table_name = 'tbl_loan_applications' AND column_name = 'dsa_admin_id') > 0,
  'ALTER TABLE tbl_loan_applications DROP COLUMN dsa_admin_id',
  'SELECT 1'
);
PREPARE dsa_stmt FROM @stmt;
EXECUTE dsa_stmt;
DEALLOCATE PREPARE dsa_stmt;

SET @stmt = IF(
  (SELECT COUNT(*) FROM information_schema.columns
   WHERE table_schema = @db_name AND table_name = 'tbl_loan_applications' AND column_name = 'branch_id') > 0,
  'ALTER TABLE tbl_loan_applications DROP COLUMN branch_id',
  'SELECT 1'
);
PREPARE dsa_stmt FROM @stmt;
EXECUTE dsa_stmt;
DEALLOCATE PREPARE dsa_stmt;

DROP TABLE IF EXISTS `tbl_dsa_lead_documents`;
DROP TABLE IF EXISTS `tbl_dsa_lead_history`;
DROP TABLE IF EXISTS `tbl_commission_entries`;
DROP TABLE IF EXISTS `tbl_dsa_settlements`;
DROP TABLE IF EXISTS `tbl_commission_rules`;
DROP TABLE IF EXISTS `tbl_dsa_leads`;
DROP TABLE IF EXISTS `tbl_branches`;
