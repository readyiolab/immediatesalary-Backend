-- Migration 046: Enhance Blacklisted Customers table
-- Adds blacklisted_by column for audit trail

-- Ensure the table exists first
CREATE TABLE IF NOT EXISTS `tbl_blacklisted_customers` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `pan_card` VARCHAR(10) DEFAULT NULL,
  `aadhaar_no_masked` VARCHAR(20) DEFAULT NULL,
  `mobile` VARCHAR(15) DEFAULT NULL,
  `reason` TEXT DEFAULT NULL,
  `blacklisted_by` INT DEFAULT NULL,
  `blacklisted_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY `uk_pan` (`pan_card`),
  KEY `idx_mobile` (`mobile`),
  KEY `idx_blacklisted_by` (`blacklisted_by`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Add blacklisted_by column if it doesn't exist (for existing tables)
SET @col_exists = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_blacklisted_customers' AND COLUMN_NAME = 'blacklisted_by');
SET @stmt = IF(@col_exists = 0, 'ALTER TABLE tbl_blacklisted_customers ADD COLUMN blacklisted_by INT DEFAULT NULL AFTER reason', 'SELECT 1');
PREPARE stmt FROM @stmt;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
