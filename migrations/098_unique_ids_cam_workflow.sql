-- Global Lead ID / LAN identifiers, persisted CAM, and CM/UW maker-checker ledger

ALTER TABLE `tbl_loan_applications`
  ADD COLUMN `legacy_lead_id` VARCHAR(64) DEFAULT NULL AFTER `lead_id`,
  ADD COLUMN `legacy_loan_account_number` VARCHAR(64) DEFAULT NULL AFTER `loan_account_number`,
  ADD COLUMN `loan_account_issued_at` DATETIME DEFAULT NULL AFTER `loan_account_number`,
  ADD COLUMN `uw_decision_at` DATETIME DEFAULT NULL AFTER `loan_account_issued_at`,
  ADD COLUMN `returned_to_credit_at` DATETIME DEFAULT NULL AFTER `uw_decision_at`;

CREATE TABLE IF NOT EXISTS `tbl_identifier_sequences` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `sequence_key` VARCHAR(40) NOT NULL,
  `current_value` BIGINT UNSIGNED NOT NULL DEFAULT 0,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_identifier_sequence_key` (`sequence_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE IF NOT EXISTS `tbl_application_cam` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `application_id` INT NOT NULL,
  `recommendation` VARCHAR(64) DEFAULT NULL,
  `policy_notes` TEXT DEFAULT NULL,
  `income_assessment` TEXT DEFAULT NULL,
  `obligation_assessment` TEXT DEFAULT NULL,
  `risk_assessment` TEXT DEFAULT NULL,
  `maker_remarks` TEXT DEFAULT NULL,
  `checker_remarks` TEXT DEFAULT NULL,
  `decision_summary` TEXT DEFAULT NULL,
  `latest_version_no` INT UNSIGNED NOT NULL DEFAULT 0,
  `last_saved_by_admin_id` INT UNSIGNED DEFAULT NULL,
  `last_submitted_version_id` BIGINT UNSIGNED DEFAULT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_application_cam_app` (`application_id`),
  KEY `idx_application_cam_saved_by` (`last_saved_by_admin_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE IF NOT EXISTS `tbl_application_cam_versions` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `application_id` INT NOT NULL,
  `cam_id` BIGINT UNSIGNED NOT NULL,
  `version_no` INT UNSIGNED NOT NULL,
  `snapshot_json` JSON NOT NULL,
  `saved_by_admin_id` INT UNSIGNED DEFAULT NULL,
  `submitted_to_role` VARCHAR(40) DEFAULT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_cam_version_app_no` (`application_id`, `version_no`),
  KEY `idx_cam_versions_cam` (`cam_id`),
  KEY `idx_cam_versions_saved_by` (`saved_by_admin_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE IF NOT EXISTS `tbl_application_review_rounds` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `application_id` INT NOT NULL,
  `round_no` INT UNSIGNED NOT NULL DEFAULT 1,
  `from_role` VARCHAR(40) DEFAULT NULL,
  `to_role` VARCHAR(40) DEFAULT NULL,
  `action` ENUM(
    'cam_saved',
    'submitted_to_underwriter',
    'returned_to_credit_manager',
    'resubmitted_to_underwriter',
    'underwriter_approved',
    'underwriter_rejected',
    'credit_manager_reassigned',
    'underwriter_reassigned',
    'document_updated',
    'note_added'
  ) NOT NULL,
  `actor_admin_id` INT UNSIGNED DEFAULT NULL,
  `actor_role` VARCHAR(40) DEFAULT NULL,
  `assignee_admin_id` INT UNSIGNED DEFAULT NULL,
  `remark` TEXT DEFAULT NULL,
  `reason_code` VARCHAR(64) DEFAULT NULL,
  `required_document` VARCHAR(128) DEFAULT NULL,
  `required_correction` TEXT DEFAULT NULL,
  `cam_version_id` BIGINT UNSIGNED DEFAULT NULL,
  `metadata` JSON DEFAULT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_review_rounds_app_time` (`application_id`, `created_at`),
  KEY `idx_review_rounds_action` (`action`, `created_at`),
  KEY `idx_review_rounds_actor` (`actor_admin_id`, `created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

INSERT INTO `tbl_identifier_sequences` (`sequence_key`, `current_value`)
SELECT 'lead_id', COALESCE(MAX(CAST(SUBSTRING(`lead_id`, 3) AS UNSIGNED)), 0)
FROM `tbl_loan_applications`
WHERE `lead_id` REGEXP '^LM[0-9]+$'
ON DUPLICATE KEY UPDATE `current_value` = GREATEST(`current_value`, VALUES(`current_value`));

INSERT INTO `tbl_identifier_sequences` (`sequence_key`, `current_value`)
SELECT 'loan_account_number', COALESCE(MAX(CAST(SUBSTRING(`loan_account_number`, 4) AS UNSIGNED)), 0)
FROM `tbl_loan_applications`
WHERE `loan_account_number` REGEXP '^LAN[0-9]+$'
ON DUPLICATE KEY UPDATE `current_value` = GREATEST(`current_value`, VALUES(`current_value`));

UPDATE `tbl_loan_applications`
SET `legacy_lead_id` = `lead_id`
WHERE `legacy_lead_id` IS NULL AND `lead_id` IS NOT NULL AND `lead_id` <> '';

UPDATE `tbl_loan_applications`
SET `legacy_loan_account_number` = `loan_account_number`
WHERE `legacy_loan_account_number` IS NULL AND `loan_account_number` IS NOT NULL AND `loan_account_number` <> '';

UPDATE `tbl_loan_applications` la
INNER JOIN (
  SELECT id, CONCAT('LM', LPAD(ROW_NUMBER() OVER (ORDER BY created_at ASC, id ASC), 6, '0')) AS new_lead_id
  FROM `tbl_loan_applications`
) numbered ON numbered.id = la.id
SET la.`lead_id` = numbered.`new_lead_id`
WHERE la.`lead_id` IS NULL
   OR la.`lead_id` = ''
   OR la.`lead_id` NOT REGEXP '^LM[0-9]+$';

UPDATE `tbl_loan_applications` la
INNER JOIN (
  SELECT id, CONCAT('LAN', LPAD(ROW_NUMBER() OVER (ORDER BY COALESCE(uw_decision_at, approved_at, disbursed_at, created_at) ASC, id ASC), 6, '0')) AS new_lan
  FROM `tbl_loan_applications`
  WHERE `application_status` IN ('approved', 'offer_sent', 'offer_accepted', 'video_declaration_pending', 'video_declaration_submitted', 'video_declaration_rejected', 'esign_pending', 'esign_completed', 'mandate_pending', 'payment_pending', 'disbursed', 'closed', 'defaulted', 'settled')
) numbered ON numbered.id = la.id
SET
  la.`loan_account_number` = numbered.`new_lan`,
  la.`loan_account_issued_at` = COALESCE(la.`loan_account_issued_at`, la.`approved_at`, la.`disbursed_at`, la.`created_at`)
WHERE la.`loan_account_number` IS NULL
   OR la.`loan_account_number` = ''
   OR la.`loan_account_number` NOT REGEXP '^LAN[0-9]+$';

INSERT INTO `tbl_identifier_sequences` (`sequence_key`, `current_value`)
SELECT 'lead_id', COALESCE(MAX(CAST(SUBSTRING(`lead_id`, 3) AS UNSIGNED)), 0)
FROM `tbl_loan_applications`
WHERE `lead_id` REGEXP '^LM[0-9]+$'
ON DUPLICATE KEY UPDATE `current_value` = GREATEST(`current_value`, VALUES(`current_value`));

INSERT INTO `tbl_identifier_sequences` (`sequence_key`, `current_value`)
SELECT 'loan_account_number', COALESCE(MAX(CAST(SUBSTRING(`loan_account_number`, 4) AS UNSIGNED)), 0)
FROM `tbl_loan_applications`
WHERE `loan_account_number` REGEXP '^LAN[0-9]+$'
ON DUPLICATE KEY UPDATE `current_value` = GREATEST(`current_value`, VALUES(`current_value`));
