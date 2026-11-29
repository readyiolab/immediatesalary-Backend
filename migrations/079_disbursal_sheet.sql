-- Disbursal sheet workflow: bank export batches + manual UTR punching
-- Safe to re-run

CREATE TABLE IF NOT EXISTS `tbl_disbursal_sheet_batches` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `batch_code` varchar(50) NOT NULL,
  `status` enum('draft','exported','completed','cancelled') NOT NULL DEFAULT 'draft',
  `total_count` int(10) unsigned NOT NULL DEFAULT 0,
  `total_amount` decimal(14,2) NOT NULL DEFAULT 0.00,
  `created_by` int(10) unsigned DEFAULT NULL,
  `created_at` datetime DEFAULT CURRENT_TIMESTAMP,
  `exported_by` int(10) unsigned DEFAULT NULL,
  `exported_at` datetime DEFAULT NULL,
  `export_file_name` varchar(255) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_batch_code` (`batch_code`),
  KEY `idx_batch_status` (`status`),
  KEY `idx_batch_created` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Extend disbursement status enum with 'queued'
SET @col_exists = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_disbursements'
    AND COLUMN_NAME = 'status'
    AND COLUMN_TYPE LIKE '%queued%'
);
SET @sql = IF(@col_exists = 0,
  'ALTER TABLE `tbl_disbursements` MODIFY COLUMN `status` enum(''initiated'',''queued'',''processing'',''success'',''failed'',''reversed'') DEFAULT ''initiated''',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- Sheet workflow columns on tbl_disbursements
SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_disbursements' AND COLUMN_NAME = 'batch_id');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_disbursements` ADD COLUMN `batch_id` int(10) unsigned DEFAULT NULL AFTER `disbursal_bank_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_disbursements' AND COLUMN_NAME = 'sheet_status');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_disbursements` ADD COLUMN `sheet_status` enum(''queued'',''exported'',''punched'',''failed'') DEFAULT ''queued'' AFTER `status`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_disbursements' AND COLUMN_NAME = 'bank_reference_no');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_disbursements` ADD COLUMN `bank_reference_no` varchar(100) DEFAULT NULL AFTER `utr_number`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_disbursements' AND COLUMN_NAME = 'disbursal_date');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_disbursements` ADD COLUMN `disbursal_date` date DEFAULT NULL AFTER `bank_reference_no`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_disbursements' AND COLUMN_NAME = 'disbursal_remark');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_disbursements` ADD COLUMN `disbursal_remark` text DEFAULT NULL AFTER `disbursal_date`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_disbursements' AND COLUMN_NAME = 'exported_by');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_disbursements` ADD COLUMN `exported_by` int(10) unsigned DEFAULT NULL AFTER `disbursal_remark`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_disbursements' AND COLUMN_NAME = 'exported_at');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_disbursements` ADD COLUMN `exported_at` datetime DEFAULT NULL AFTER `exported_by`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_disbursements' AND COLUMN_NAME = 'punched_by');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_disbursements` ADD COLUMN `punched_by` int(10) unsigned DEFAULT NULL AFTER `exported_at`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_disbursements' AND COLUMN_NAME = 'punched_at');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_disbursements` ADD COLUMN `punched_at` datetime DEFAULT NULL AFTER `punched_by`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_disbursements' AND COLUMN_NAME = 'failure_code');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_disbursements` ADD COLUMN `failure_code` varchar(100) DEFAULT NULL AFTER `punched_at`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- Indexes
SET @idx = (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_disbursements' AND INDEX_NAME = 'idx_disb_sheet_batch');
SET @sql = IF(@idx = 0, 'ALTER TABLE `tbl_disbursements` ADD INDEX `idx_disb_sheet_batch` (`sheet_status`, `batch_id`)', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @idx = (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_disbursements' AND INDEX_NAME = 'idx_disb_bank_ref');
SET @sql = IF(@idx = 0, 'ALTER TABLE `tbl_disbursements` ADD INDEX `idx_disb_bank_ref` (`bank_reference_no`)', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- Ensure penny-drop matched name exists (used on disbursal sheet)
SET @col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_disbursal_bank_details' AND COLUMN_NAME = 'bank_matched_name');
SET @sql = IF(@col = 0, 'ALTER TABLE `tbl_disbursal_bank_details` ADD COLUMN `bank_matched_name` varchar(255) DEFAULT NULL AFTER `penny_drop_ref`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
