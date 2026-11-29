-- Penalty-only waiver closure ("Closed Without Full Penalty")
-- Safe to re-run

SET FOREIGN_KEY_CHECKS=0;

CREATE TABLE IF NOT EXISTS `tbl_penalty_waivers` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `loan_application_id` int(10) unsigned NOT NULL,
  `user_id` int(10) unsigned NOT NULL,
  `outstanding_amount` decimal(12,2) NOT NULL,
  `contract_due` decimal(12,2) NOT NULL,
  `penalty_amount` decimal(12,2) NOT NULL,
  `agreed_settlement_amount` decimal(12,2) NOT NULL,
  `amount_received` decimal(12,2) NOT NULL DEFAULT 0.00,
  `waiver_amount` decimal(12,2) NOT NULL,
  `reason` text NOT NULL,
  `approval_reference` varchar(255) DEFAULT NULL,
  `status` enum('pending_approval','approved','rejected','closed','cancelled') NOT NULL DEFAULT 'pending_approval',
  `requested_by_admin` int(10) unsigned NOT NULL,
  `approved_by_admin` int(10) unsigned DEFAULT NULL,
  `approval_remarks` text DEFAULT NULL,
  `action_taken_at` datetime DEFAULT NULL,
  `closed_at` datetime DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_pw_loan` (`loan_application_id`),
  KEY `idx_pw_status` (`status`),
  KEY `idx_pw_loan_status` (`loan_application_id`, `status`),
  CONSTRAINT `fk_pw_loan` FOREIGN KEY (`loan_application_id`) REFERENCES `tbl_loan_applications` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_pw_user` FOREIGN KEY (`user_id`) REFERENCES `tbl_users` (`id`),
  CONSTRAINT `fk_pw_maker` FOREIGN KEY (`requested_by_admin`) REFERENCES `tbl_admins` (`id`),
  CONSTRAINT `fk_pw_checker` FOREIGN KEY (`approved_by_admin`) REFERENCES `tbl_admins` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

SET @col_type := (
  SELECT COLUMN_TYPE
  FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_collection_punches'
    AND COLUMN_NAME = 'collection_type'
);
SET @needs_alter := (
  SELECT IF(
    @col_type IS NOT NULL AND @col_type NOT LIKE '%penalty_waiver_close%',
    1,
    0
  )
);
SET @sql := IF(
  @needs_alter = 1,
  "ALTER TABLE `tbl_collection_punches`
     MODIFY COLUMN `collection_type`
     ENUM('full_payment','part_payment','settlement','prepayment','penalty_waiver_close')
     NOT NULL DEFAULT 'full_payment'",
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_collection_punches'
    AND COLUMN_NAME = 'penalty_waiver_id'
);
SET @sql := IF(
  @col = 0,
  'ALTER TABLE `tbl_collection_punches` ADD COLUMN `penalty_waiver_id` INT NULL DEFAULT NULL AFTER `settlement_request_id`',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @idx := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_collection_punches'
    AND INDEX_NAME = 'idx_cp_penalty_waiver'
);
SET @sql := IF(
  @idx = 0,
  'ALTER TABLE `tbl_collection_punches` ADD INDEX `idx_cp_penalty_waiver` (`penalty_waiver_id`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET FOREIGN_KEY_CHECKS=1;
