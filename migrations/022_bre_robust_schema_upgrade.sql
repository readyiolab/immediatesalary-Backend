-- BRE Robust Schema Upgrade
-- Adding columns required for 43-rule implementation

SET FOREIGN_KEY_CHECKS=0;

-- 1. Update User Profiles
ALTER TABLE `tbl_user_profiles`
ADD COLUMN `user_type` ENUM('standard', 'premium', 'high_income', 'repeat', 'employee') DEFAULT 'standard',
ADD COLUMN `office_email` VARCHAR(255) DEFAULT NULL,
ADD COLUMN `residence_since_months` INT DEFAULT 0;

-- 2. Update Bank Statements for Account Aggregator and Fraud Scouring
ALTER TABLE `tbl_bank_statements`
ADD COLUMN `fraud_score` INT DEFAULT 0,
ADD COLUMN `account_aggregator_data` TINYINT(1) DEFAULT 0,
ADD COLUMN `account_aggregator_no` VARCHAR(50) DEFAULT NULL,
ADD COLUMN `account_aggregator_ifsc` VARCHAR(20) DEFAULT NULL,
ADD COLUMN `average_balance` DECIMAL(12,2) DEFAULT 0.00;

-- 3. Update CIBIL Reports
ALTER TABLE `tbl_cibil_reports`
ADD COLUMN `inquiries_last_30_days` INT DEFAULT 0,
ADD COLUMN `overdue_accounts` INT DEFAULT 0;

-- 4. Update Loan Applications for BRE Limits
ALTER TABLE `tbl_loan_applications`
ADD COLUMN `recommended_loan_amount` DECIMAL(12,2) DEFAULT NULL,
ADD COLUMN `recommended_loan_tenure` INT DEFAULT NULL,
ADD COLUMN `final_fodr_percentage` DECIMAL(5,2) DEFAULT NULL,
ADD COLUMN `eligible_for_reloan` TINYINT(1) DEFAULT 0;

-- 5. Create City Sourcing Config Table
CREATE TABLE IF NOT EXISTS `tbl_city_sourcing_config` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `city_name` VARCHAR(100) NOT NULL,
  `city_category` ENUM('A', 'B', 'C') DEFAULT 'B',
  `is_serviceable` TINYINT(1) DEFAULT 1,
  `is_trial_sourcing` TINYINT(1) DEFAULT 0,
  `min_salary` DECIMAL(12,2) DEFAULT 20000.00,
  `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY `uk_city_name` (`city_name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 6. Create Blacklisted Customers Table
CREATE TABLE IF NOT EXISTS `tbl_blacklisted_customers` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `pan_card` VARCHAR(10) NOT NULL,
  `aadhaar_no_masked` VARCHAR(20) DEFAULT NULL,
  `mobile` VARCHAR(15) DEFAULT NULL,
  `reason` TEXT DEFAULT NULL,
  `blacklisted_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY `uk_pan` (`pan_card`),
  KEY `idx_mobile` (`mobile`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET FOREIGN_KEY_CHECKS=1;
