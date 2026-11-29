CREATE TABLE IF NOT EXISTS `tbl_document_zip_jobs` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `loan_application_id` INT UNSIGNED NOT NULL,
  `requester_admin_id` INT UNSIGNED NULL,
  `requester_user_id` INT UNSIGNED NULL,
  `status` VARCHAR(20) NOT NULL DEFAULT 'queued',
  `attempt_count` TINYINT UNSIGNED NOT NULL DEFAULT 0,
  `file_path` VARCHAR(500) NULL,
  `file_name` VARCHAR(255) NULL,
  `error_message` VARCHAR(500) NULL,
  `expires_at` DATETIME NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `finished_at` DATETIME NULL,
  PRIMARY KEY (`id`),
  KEY `idx_zip_jobs_app_status` (`loan_application_id`, `status`),
  KEY `idx_zip_jobs_expires` (`expires_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
