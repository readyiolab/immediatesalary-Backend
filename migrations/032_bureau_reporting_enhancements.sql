-- Bureau Reporting and Advanced Collections Enhancements
-- 032_bureau_reporting_enhancements.sql

-- 1. Create table for tracking Bureau Exports
CREATE TABLE IF NOT EXISTS `tbl_bureau_exports` (
    `id` INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    `export_type` ENUM('cibil', 'experian', 'equifax', 'other') NOT NULL DEFAULT 'cibil',
    `file_path` VARCHAR(255) NOT NULL,
    `record_count` INT UNSIGNED DEFAULT 0,
    `period_month` TINYINT UNSIGNED NOT NULL,
    `period_year` SMALLINT UNSIGNED NOT NULL,
    `created_by` INT UNSIGNED,
    `status` ENUM('pending', 'completed', 'failed') DEFAULT 'completed',
    `created_at` DATETIME DEFAULT CURRENT_TIMESTAMP,
    INDEX `idx_period` (`period_year`, `period_month`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 2. Add Visit Required flags to collection followups
-- Check if table exists first (though tables.js says it does)
ALTER TABLE `tbl_collection_followups` 
ADD COLUMN `is_visit_required` TINYINT(1) DEFAULT 0 AFTER `contact_attempts`,
ADD COLUMN `visit_status` ENUM('pending', 'scheduled', 'completed', 'cancelled') DEFAULT 'pending' AFTER `is_visit_required`,
ADD INDEX `idx_visit_req` (`is_visit_required`),
ADD INDEX `idx_visit_status` (`visit_status`);

-- 3. Add Visit Remark type to collection remarks
-- Enums in MySQL require ALTER TABLE if they aren't flexible. 
-- tbl_collection_remarks already has remark_type ENUM('general', 'promise_to_pay', 'dispute', 'escalation', 'payment_received')
-- We will add 'field_visit' to it.
ALTER TABLE `tbl_collection_remarks` 
MODIFY COLUMN `remark_type` ENUM('general', 'promise_to_pay', 'dispute', 'escalation', 'payment_received', 'field_visit') DEFAULT 'general';
