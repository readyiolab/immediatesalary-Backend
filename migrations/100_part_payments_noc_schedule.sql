-- Migration: 100_part_payments_noc_schedule.sql
-- Part-payment ledger and delayed NOC scheduling on loan closure

SET FOREIGN_KEY_CHECKS=0;

CREATE TABLE IF NOT EXISTS `tbl_part_payments` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `loan_application_id` int(10) unsigned NOT NULL,
  `user_id` int(10) unsigned NOT NULL,
  `amount` decimal(12,2) NOT NULL,
  `allocated_amount` decimal(12,2) NOT NULL DEFAULT 0.00,
  `payment_date` date NOT NULL,
  `payment_mode` varchar(50) NOT NULL DEFAULT 'cash',
  `reference_no` varchar(100) DEFAULT NULL,
  `recorded_by_admin` int(10) unsigned NOT NULL,
  `remarks` text DEFAULT NULL,
  `status` enum('recorded','allocated','reversed') NOT NULL DEFAULT 'recorded',
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_part_pay_loan` (`loan_application_id`),
  KEY `idx_part_pay_user` (`user_id`),
  KEY `idx_part_pay_date` (`payment_date`),
  CONSTRAINT `fk_part_pay_loan` FOREIGN KEY (`loan_application_id`) REFERENCES `tbl_loan_applications` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_part_pay_user` FOREIGN KEY (`user_id`) REFERENCES `tbl_users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_part_pay_admin` FOREIGN KEY (`recorded_by_admin`) REFERENCES `tbl_admins` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_loan_applications' AND COLUMN_NAME = 'noc_status');
SET @sql = IF(@col = 0,
  "ALTER TABLE `tbl_loan_applications`
     ADD COLUMN `noc_status` enum('none','pending','scheduled','issued','sent') NOT NULL DEFAULT 'none' AFTER `noc_url`,
     ADD COLUMN `noc_eligible_at` datetime DEFAULT NULL AFTER `noc_status`,
     ADD COLUMN `noc_issued_at` datetime DEFAULT NULL AFTER `noc_eligible_at`",
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @idx = (SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_loan_applications' AND INDEX_NAME = 'idx_loan_noc_schedule');
SET @sql = IF(@idx = 0,
  'ALTER TABLE `tbl_loan_applications` ADD INDEX `idx_loan_noc_schedule` (`noc_status`, `noc_eligible_at`)',
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- Backfill: loans with noc_url already set are treated as issued
UPDATE `tbl_loan_applications`
SET `noc_status` = 'issued',
    `noc_issued_at` = COALESCE(`noc_issued_at`, `closed_at`, `updated_at`)
WHERE `noc_url` IS NOT NULL AND `noc_url` != '' AND (`noc_status` IS NULL OR `noc_status` = 'none');

-- Closed loans without NOC yet: schedule from closed_at + 3 days (or now + 3 days)
UPDATE `tbl_loan_applications`
SET `noc_status` = 'scheduled',
    `noc_eligible_at` = DATE_ADD(COALESCE(`closed_at`, NOW()), INTERVAL 3 DAY)
WHERE `application_status` = 'closed'
  AND (`noc_url` IS NULL OR `noc_url` = '')
  AND (`noc_status` IS NULL OR `noc_status` IN ('none', 'pending'));

SET FOREIGN_KEY_CHECKS=1;
