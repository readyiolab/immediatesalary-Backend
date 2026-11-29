-- Migration: Bank statement reconciliation audit batches
-- Date: 2026-06-04

CREATE TABLE IF NOT EXISTS `tbl_reconciliation_batches` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `admin_id` INT UNSIGNED NOT NULL,
  `file_name` VARCHAR(255) NOT NULL,
  `file_hash` CHAR(64) NOT NULL,
  `sheet_name` VARCHAR(120) DEFAULT NULL,
  `storage_path` VARCHAR(500) DEFAULT NULL,
  `status` ENUM('pending', 'processing', 'completed', 'failed', 'committed') NOT NULL DEFAULT 'pending',
  `processing_mode` ENUM('sync', 'async') NOT NULL DEFAULT 'sync',
  `total_rows` INT UNSIGNED NOT NULL DEFAULT 0,
  `summary_json` JSON DEFAULT NULL,
  `error_message` TEXT DEFAULT NULL,
  `committed_count` INT UNSIGNED NOT NULL DEFAULT 0,
  `failed_commit_count` INT UNSIGNED NOT NULL DEFAULT 0,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `completed_at` TIMESTAMP NULL DEFAULT NULL,
  `committed_at` TIMESTAMP NULL DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_recon_admin_created` (`admin_id`, `created_at`),
  KEY `idx_recon_status` (`status`),
  KEY `idx_recon_file_hash` (`file_hash`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `tbl_reconciliation_items` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `batch_id` INT UNSIGNED NOT NULL,
  `item_type` ENUM('match', 'mismatch', 'unmatched') NOT NULL,
  `repayment_id` INT UNSIGNED DEFAULT NULL,
  `settlement_id` INT UNSIGNED DEFAULT NULL,
  `application_number` VARCHAR(50) DEFAULT NULL,
  `customer_name` VARCHAR(150) DEFAULT NULL,
  `amount` DECIMAL(12, 2) DEFAULT NULL,
  `expected_amount` DECIMAL(12, 2) DEFAULT NULL,
  `emi_number` VARCHAR(20) DEFAULT NULL,
  `utr_number` VARCHAR(100) DEFAULT NULL,
  `match_type` VARCHAR(30) DEFAULT NULL,
  `item_status` VARCHAR(30) DEFAULT NULL,
  `confidence` ENUM('high', 'review') DEFAULT NULL,
  `auto_selectable` TINYINT(1) NOT NULL DEFAULT 0,
  `narration_preview` VARCHAR(200) DEFAULT NULL,
  `unmatched_reason` VARCHAR(255) DEFAULT NULL,
  `unmatched_reference` VARCHAR(50) DEFAULT NULL,
  `committed_at` TIMESTAMP NULL DEFAULT NULL,
  `commit_status` ENUM('pending', 'success', 'failed', 'skipped') NOT NULL DEFAULT 'pending',
  `commit_error` VARCHAR(500) DEFAULT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_recon_item_batch_type` (`batch_id`, `item_type`),
  KEY `idx_recon_item_repayment` (`repayment_id`),
  CONSTRAINT `fk_recon_items_batch` FOREIGN KEY (`batch_id`) REFERENCES `tbl_reconciliation_batches` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
