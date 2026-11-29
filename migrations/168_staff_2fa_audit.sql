-- Staff authenticator 2FA, recovery codes, login challenges, append-only auth audit, and sessions.
-- Historical loan and customer rows are not modified. Drop these new tables to roll back.

SET @col = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_admins' AND COLUMN_NAME = 'totp_last_step'
);
SET @sql = IF(@col = 0,
  'ALTER TABLE `tbl_admins` ADD COLUMN `totp_last_step` BIGINT NULL AFTER `two_factor_secret`',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_users' AND COLUMN_NAME = 'totp_last_step'
);
SET @sql = IF(@col = 0,
  'ALTER TABLE `tbl_users` ADD COLUMN `totp_last_step` BIGINT NULL',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

CREATE TABLE IF NOT EXISTS `tbl_role_2fa_policies` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `role_id` INT NOT NULL,
  `enforcement` ENUM('required','optional') NOT NULL DEFAULT 'optional',
  `allow_email_otp` TINYINT(1) NOT NULL DEFAULT 0,
  `grace_until` DATETIME NULL,
  `updated_by_admin_id` INT NULL,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_role_2fa_policy` (`role_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO `tbl_role_2fa_policies` (`role_id`, `enforcement`, `allow_email_otp`, `grace_until`)
SELECT r.id,
  CASE
    WHEN r.role_code IN (
      'super_admin','org_admin','admin','credit_manager','underwriter','approver',
      'operations','operations_manager','collection_manager','collection_executive',
      'telecaller','branch_manager','sales_manager'
    ) THEN 'required'
    ELSE 'optional'
  END,
  CASE
    WHEN r.role_code IN ('super_admin','org_admin') THEN 0
    WHEN r.role_code IN (
      'admin','credit_manager','underwriter','approver','operations','operations_manager',
      'collection_manager','collection_executive','telecaller','branch_manager','sales_manager'
    ) THEN 0
    ELSE 1
  END,
  DATE_ADD(UTC_TIMESTAMP(), INTERVAL 14 DAY)
FROM `tbl_roles` r
WHERE NOT EXISTS (
  SELECT 1 FROM `tbl_role_2fa_policies` p WHERE p.role_id = r.id
);

CREATE TABLE IF NOT EXISTS `tbl_admin_recovery_codes` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `admin_id` INT UNSIGNED NOT NULL,
  `code_hash` CHAR(64) NOT NULL,
  `used_at` DATETIME NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_admin_recovery` (`admin_id`, `used_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `tbl_admin_auth_challenges` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `admin_id` INT UNSIGNED NOT NULL,
  `token_hash` CHAR(64) NOT NULL,
  `purpose` ENUM('enroll','login') NOT NULL,
  `pending_secret_enc` TEXT NULL,
  `email_otp_hash` CHAR(64) NULL,
  `email_otp_expires_at` DATETIME NULL,
  `expires_at` DATETIME NOT NULL,
  `consumed_at` DATETIME NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_challenge_hash` (`token_hash`),
  KEY `idx_challenge_admin` (`admin_id`, `purpose`, `expires_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `tbl_auth_audit_events` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `event_uuid` CHAR(36) NOT NULL,
  `admin_id` INT UNSIGNED NULL,
  `account_label` VARCHAR(255) NULL,
  `role_code` VARCHAR(64) NULL,
  `event_type` VARCHAR(64) NOT NULL,
  `outcome` ENUM('success','failure','blocked','challenged','revoked') NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `ip_address` VARCHAR(45) NULL,
  `user_agent` VARCHAR(512) NULL,
  `browser_name` VARCHAR(80) NULL,
  `os_name` VARCHAR(80) NULL,
  `device_type` VARCHAR(40) NULL,
  `country` VARCHAR(80) NULL,
  `region` VARCHAR(80) NULL,
  `city` VARCHAR(80) NULL,
  `location_status` ENUM('unavailable','approximate') NOT NULL DEFAULT 'unavailable',
  `auth_method` VARCHAR(32) NULL,
  `two_factor_method` VARCHAR(32) NULL,
  `failure_category` VARCHAR(64) NULL,
  `session_ref` CHAR(64) NULL,
  `request_id` VARCHAR(64) NULL,
  `risk_flags` JSON NULL,
  `admin_action` VARCHAR(64) NULL,
  `reason` VARCHAR(500) NULL,
  `prev_hash` CHAR(64) NULL,
  `event_hash` CHAR(64) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_auth_event_uuid` (`event_uuid`),
  KEY `idx_auth_created` (`created_at`),
  KEY `idx_auth_admin` (`admin_id`),
  KEY `idx_auth_role` (`role_code`),
  KEY `idx_auth_type` (`event_type`),
  KEY `idx_auth_outcome` (`outcome`),
  KEY `idx_auth_ip` (`ip_address`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `tbl_admin_sessions` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `session_id` CHAR(36) NOT NULL,
  `admin_id` INT UNSIGNED NOT NULL,
  `role_code` VARCHAR(64) NULL,
  `login_at` DATETIME NOT NULL,
  `last_activity_at` DATETIME NOT NULL,
  `ip_address` VARCHAR(45) NULL,
  `user_agent` VARCHAR(512) NULL,
  `browser_name` VARCHAR(80) NULL,
  `os_name` VARCHAR(80) NULL,
  `auth_method` VARCHAR(32) NULL,
  `two_factor_completed` TINYINT(1) NOT NULL DEFAULT 0,
  `expires_at` DATETIME NOT NULL,
  `revoked_at` DATETIME NULL,
  `revoke_reason` VARCHAR(255) NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_admin_session` (`session_id`),
  KEY `idx_admin_sessions_admin` (`admin_id`, `revoked_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO tbl_role_permissions
  (role_id, permission_code, can_view, can_create, can_edit, can_delete)
SELECT r.id, 'admin.security_audit', 1, 1, 1, 0
FROM tbl_roles r
WHERE r.role_code = 'super_admin'
  AND NOT EXISTS (
    SELECT 1 FROM tbl_role_permissions rp
    WHERE rp.role_id = r.id AND rp.permission_code = 'admin.security_audit'
  );
