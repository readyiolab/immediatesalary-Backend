CREATE TABLE IF NOT EXISTS `tbl_legal_notice_batches` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `created_by` BIGINT UNSIGNED NOT NULL,
  `sent_by` BIGINT UNSIGNED NULL,
  `status` VARCHAR(32) NOT NULL DEFAULT 'draft',
  `total_count` INT UNSIGNED NOT NULL DEFAULT 0,
  `sent_count` INT UNSIGNED NOT NULL DEFAULT 0,
  `failed_count` INT UNSIGNED NOT NULL DEFAULT 0,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_legal_notice_batches_creator` (`created_by`, `id`),
  KEY `idx_legal_notice_batches_status` (`status`, `id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `tbl_legal_notices` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `batch_id` BIGINT UNSIGNED NOT NULL,
  `loan_application_id` BIGINT UNSIGNED NOT NULL,
  `borrower_user_id` BIGINT UNSIGNED NULL,
  `recipient_email` VARCHAR(254) NULL,
  `snapshot_json` JSON NULL,
  `status` VARCHAR(32) NOT NULL DEFAULT 'ready',
  `sent_at` DATETIME NULL,
  `downloaded_by` BIGINT UNSIGNED NULL,
  `downloaded_at` DATETIME NULL,
  `message_id` VARCHAR(255) NULL,
  `failure_reason` VARCHAR(500) NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_legal_notice_batch_loan` (`batch_id`, `loan_application_id`),
  KEY `idx_legal_notices_batch_status` (`batch_id`, `status`, `id`),
  KEY `idx_legal_notices_loan` (`loan_application_id`, `id`),
  CONSTRAINT `fk_legal_notices_batch` FOREIGN KEY (`batch_id`)
    REFERENCES `tbl_legal_notice_batches` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
