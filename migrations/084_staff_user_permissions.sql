-- Migration 084: Branches, admin profile fields, per-user permission overrides

CREATE TABLE IF NOT EXISTS `tbl_branches` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `branch_code` VARCHAR(50) NOT NULL,
  `branch_name` VARCHAR(100) NOT NULL,
  `status` ENUM('active','inactive') NOT NULL DEFAULT 'active',
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_branch_code` (`branch_code`),
  KEY `idx_branch_status` (`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO `tbl_branches` (`branch_code`, `branch_name`, `status`)
SELECT 'DELHI', 'Delhi', 'active' FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM `tbl_branches` WHERE `branch_code` = 'DELHI');

INSERT INTO `tbl_branches` (`branch_code`, `branch_name`, `status`)
SELECT 'NOIDA', 'Noida', 'active' FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM `tbl_branches` WHERE `branch_code` = 'NOIDA');

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_admins' AND COLUMN_NAME = 'username');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_admins` ADD COLUMN `username` VARCHAR(50) DEFAULT NULL AFTER `full_name`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_admins' AND COLUMN_NAME = 'avatar_url');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_admins` ADD COLUMN `avatar_url` VARCHAR(500) DEFAULT NULL AFTER `username`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @idx = (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_admins' AND INDEX_NAME = 'uq_admins_username');
SET @sql = IF(@idx = 0, 'ALTER TABLE `tbl_admins` ADD UNIQUE KEY `uq_admins_username` (`username`)', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

CREATE TABLE IF NOT EXISTS `tbl_admin_permissions` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `admin_id` INT UNSIGNED NOT NULL,
  `permission_code` VARCHAR(100) NOT NULL,
  `can_view` TINYINT(1) NOT NULL DEFAULT 0,
  `can_create` TINYINT(1) NOT NULL DEFAULT 0,
  `can_edit` TINYINT(1) NOT NULL DEFAULT 0,
  `can_delete` TINYINT(1) NOT NULL DEFAULT 0,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_admin_permission` (`admin_id`, `permission_code`),
  KEY `idx_admin_perm_admin` (`admin_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
