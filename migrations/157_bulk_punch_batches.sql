-- Asynchronous bulk Apply Reference batches.
-- Safe to re-run.

CREATE TABLE IF NOT EXISTS `tbl_bulk_punch_batches` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `batch_code` varchar(40) NOT NULL,
  `parent_batch_id` int(10) unsigned DEFAULT NULL,
  `created_by` int(10) unsigned NOT NULL,
  `request_key` varchar(80) DEFAULT NULL,
  `correlation_id` varchar(64) DEFAULT NULL,
  `status` enum(
    'DRAFT','VALIDATING','READY','PROCESSING',
    'COMPLETED','PARTIALLY_COMPLETED','FAILED','CANCELLED'
  ) NOT NULL DEFAULT 'VALIDATING',
  `total_records` int(10) unsigned NOT NULL DEFAULT 0,
  `pending_records` int(10) unsigned NOT NULL DEFAULT 0,
  `processing_records` int(10) unsigned NOT NULL DEFAULT 0,
  `success_records` int(10) unsigned NOT NULL DEFAULT 0,
  `failed_records` int(10) unsigned NOT NULL DEFAULT 0,
  `skipped_records` int(10) unsigned NOT NULL DEFAULT 0,
  `cancelled_records` int(10) unsigned NOT NULL DEFAULT 0,
  `failure_summary` text DEFAULT NULL,
  `started_at` datetime DEFAULT NULL,
  `completed_at` datetime DEFAULT NULL,
  `created_at` datetime DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_bulk_punch_batch_code` (`batch_code`),
  UNIQUE KEY `uq_bulk_punch_request_key` (`request_key`),
  KEY `idx_bulk_punch_batch_status` (`status`),
  KEY `idx_bulk_punch_batch_created` (`created_at`),
  KEY `idx_bulk_punch_batch_parent` (`parent_batch_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `tbl_bulk_punch_items` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `batch_id` int(10) unsigned NOT NULL,
  `disbursement_id` int(10) unsigned DEFAULT NULL,
  `lan` varchar(64) NOT NULL,
  `bank_reference` varchar(100) DEFAULT NULL,
  `disbursal_date` date DEFAULT NULL,
  `remark` text DEFAULT NULL,
  `status` enum(
    'PENDING','VALIDATING','READY','PROCESSING','SUCCESS','FAILED','SKIPPED','CANCELLED'
  ) NOT NULL DEFAULT 'PENDING',
  `error_code` varchar(64) DEFAULT NULL,
  `error_message` varchar(500) DEFAULT NULL,
  `retry_count` int(10) unsigned NOT NULL DEFAULT 0,
  `idempotency_key` varchar(120) NOT NULL,
  `claim_token` varchar(64) DEFAULT NULL,
  `next_attempt_at` datetime DEFAULT NULL,
  `processed_at` datetime DEFAULT NULL,
  `created_at` datetime DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_bulk_punch_item_key` (`idempotency_key`),
  UNIQUE KEY `uq_bulk_punch_batch_lan` (`batch_id`, `lan`),
  KEY `idx_bulk_punch_item_batch_status` (`batch_id`, `status`, `id`),
  KEY `idx_bulk_punch_item_lan` (`lan`),
  KEY `idx_bulk_punch_item_utr` (`bank_reference`),
  KEY `idx_bulk_punch_item_status` (`status`),
  KEY `idx_bulk_punch_item_created` (`created_at`),
  KEY `idx_bulk_punch_item_next` (`status`, `next_attempt_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Success-only UTR key. NULL when the row is not a successful punch, so retries and failures do not collide.
SET @col = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_disbursements' AND COLUMN_NAME = 'utr_success_key'
);
SET @sql = IF(@col = 0,
  'ALTER TABLE `tbl_disbursements` ADD COLUMN `utr_success_key` varchar(100) GENERATED ALWAYS AS (CASE WHEN `status` = ''success'' AND `bank_reference_no` IS NOT NULL AND CHAR_LENGTH(TRIM(`bank_reference_no`)) > 0 THEN UPPER(TRIM(`bank_reference_no`)) ELSE NULL END) STORED',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @dup = (
  SELECT COUNT(*) FROM (
    SELECT UPPER(TRIM(`bank_reference_no`)) AS k
    FROM `tbl_disbursements`
    WHERE `status` = 'success'
      AND `bank_reference_no` IS NOT NULL
      AND CHAR_LENGTH(TRIM(`bank_reference_no`)) > 0
    GROUP BY k
    HAVING COUNT(*) > 1
  ) d
);
SET @idx = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_disbursements' AND INDEX_NAME = 'uq_disb_success_utr'
);
SET @sql = IF(@idx = 0 AND @dup = 0,
  'ALTER TABLE `tbl_disbursements` ADD UNIQUE KEY `uq_disb_success_utr` (`utr_success_key`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
