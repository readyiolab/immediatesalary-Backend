-- Stage-event audit trail, UW/Ops owners, telecaller timeline fields

CREATE TABLE IF NOT EXISTS `tbl_application_stage_events` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `application_id` INT NOT NULL,
  `stage` VARCHAR(40) NOT NULL,
  `event_type` ENUM('entered','exited','assigned','reassigned','completed','rejected') NOT NULL,
  `from_status` VARCHAR(50) DEFAULT NULL,
  `to_status` VARCHAR(50) DEFAULT NULL,
  `owner_admin_id` INT UNSIGNED DEFAULT NULL,
  `previous_owner_admin_id` INT UNSIGNED DEFAULT NULL,
  `actor_admin_id` INT UNSIGNED DEFAULT NULL,
  `actor_user_id` INT UNSIGNED DEFAULT NULL,
  `actor_type` ENUM('admin','user','system') NOT NULL DEFAULT 'system',
  `occurred_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `duration_seconds` INT UNSIGNED DEFAULT NULL,
  `metadata` JSON DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_ase_app_time` (`application_id`, `occurred_at`),
  KEY `idx_ase_stage_time` (`stage`, `occurred_at`),
  KEY `idx_ase_owner_stage` (`owner_admin_id`, `stage`),
  KEY `idx_ase_event` (`event_type`, `stage`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

ALTER TABLE `tbl_loan_applications`
  ADD COLUMN `underwriter_assigned_to` INT UNSIGNED DEFAULT NULL AFTER `credit_assigned_at`,
  ADD COLUMN `underwriter_assigned_at` DATETIME DEFAULT NULL AFTER `underwriter_assigned_to`,
  ADD COLUMN `ops_assigned_to` INT UNSIGNED DEFAULT NULL AFTER `underwriter_assigned_at`,
  ADD COLUMN `ops_assigned_at` DATETIME DEFAULT NULL AFTER `ops_assigned_to`,
  ADD COLUMN `first_contact_at` DATETIME DEFAULT NULL AFTER `last_call_at`,
  ADD COLUMN `application_started_at` DATETIME DEFAULT NULL AFTER `first_contact_at`,
  ADD COLUMN `application_completed_at` DATETIME DEFAULT NULL AFTER `application_started_at`,
  ADD COLUMN `abandoned_at` DATETIME DEFAULT NULL AFTER `application_completed_at`;

CREATE INDEX `idx_loan_uw_assigned` ON `tbl_loan_applications` (`underwriter_assigned_to`, `application_status`);
CREATE INDEX `idx_loan_ops_assigned` ON `tbl_loan_applications` (`ops_assigned_to`, `application_status`);
CREATE INDEX `idx_loan_tele_workload` ON `tbl_loan_applications` (`assigned_to`, `application_status`, `updated_at`);
