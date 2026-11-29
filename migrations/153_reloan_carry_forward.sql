-- Migration 153: Reloan carry-forward provenance.
-- A reloan lead receives copies of the previous lead's UAN fetch, references and documents.
-- Copies point back at their source row; originals are never modified.
-- Additive and idempotent (no DELIMITER; works with migrate.js statement splitter).

-- tbl_uan_verifications
SET @exist := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_uan_verifications' AND COLUMN_NAME = 'source_application_id');
SET @sqlstmt := IF(@exist = 0, 'ALTER TABLE `tbl_uan_verifications` ADD COLUMN `source_application_id` INT NULL DEFAULT NULL', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @exist := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_uan_verifications' AND COLUMN_NAME = 'carried_forward_at');
SET @sqlstmt := IF(@exist = 0, 'ALTER TABLE `tbl_uan_verifications` ADD COLUMN `carried_forward_at` DATETIME NULL DEFAULT NULL', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_reference_details
SET @exist := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_reference_details' AND COLUMN_NAME = 'source_reference_id');
SET @sqlstmt := IF(@exist = 0, 'ALTER TABLE `tbl_reference_details` ADD COLUMN `source_reference_id` INT UNSIGNED NULL DEFAULT NULL', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @exist := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_reference_details' AND COLUMN_NAME = 'auto_verified');
SET @sqlstmt := IF(@exist = 0, 'ALTER TABLE `tbl_reference_details` ADD COLUMN `auto_verified` TINYINT(1) NOT NULL DEFAULT 0', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @exist := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_reference_details' AND COLUMN_NAME = 'verification_source_application_id');
SET @sqlstmt := IF(@exist = 0, 'ALTER TABLE `tbl_reference_details` ADD COLUMN `verification_source_application_id` INT UNSIGNED NULL DEFAULT NULL', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @exist := (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_reference_details' AND INDEX_NAME = 'idx_ref_user_mobile');
SET @sqlstmt := IF(@exist = 0, 'ALTER TABLE `tbl_reference_details` ADD INDEX `idx_ref_user_mobile` (`user_id`, `reference_mobile`)', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_residence_proofs
SET @exist := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_residence_proofs' AND COLUMN_NAME = 'source_application_id');
SET @sqlstmt := IF(@exist = 0, 'ALTER TABLE `tbl_residence_proofs` ADD COLUMN `source_application_id` INT UNSIGNED NULL DEFAULT NULL, ADD COLUMN `source_document_id` INT UNSIGNED NULL DEFAULT NULL, ADD COLUMN `carried_forward_at` DATETIME NULL DEFAULT NULL', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @exist := (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_residence_proofs' AND INDEX_NAME = 'idx_residence_public_id');
SET @sqlstmt := IF(@exist = 0, 'ALTER TABLE `tbl_residence_proofs` ADD INDEX `idx_residence_public_id` (`cloudinary_public_id`)', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_bank_statements
SET @exist := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_bank_statements' AND COLUMN_NAME = 'source_application_id');
SET @sqlstmt := IF(@exist = 0, 'ALTER TABLE `tbl_bank_statements` ADD COLUMN `source_application_id` INT UNSIGNED NULL DEFAULT NULL, ADD COLUMN `source_document_id` INT UNSIGNED NULL DEFAULT NULL, ADD COLUMN `carried_forward_at` DATETIME NULL DEFAULT NULL', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @exist := (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_bank_statements' AND INDEX_NAME = 'idx_bank_stmt_public_id');
SET @sqlstmt := IF(@exist = 0, 'ALTER TABLE `tbl_bank_statements` ADD INDEX `idx_bank_stmt_public_id` (`cloudinary_public_id`)', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_salary_slips
SET @exist := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_salary_slips' AND COLUMN_NAME = 'source_application_id');
SET @sqlstmt := IF(@exist = 0, 'ALTER TABLE `tbl_salary_slips` ADD COLUMN `source_application_id` INT UNSIGNED NULL DEFAULT NULL, ADD COLUMN `source_document_id` INT UNSIGNED NULL DEFAULT NULL, ADD COLUMN `carried_forward_at` DATETIME NULL DEFAULT NULL', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @exist := (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_salary_slips' AND INDEX_NAME = 'idx_salary_slip_public_id');
SET @sqlstmt := IF(@exist = 0, 'ALTER TABLE `tbl_salary_slips` ADD INDEX `idx_salary_slip_public_id` (`cloudinary_public_id`)', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_application_other_documents
SET @exist := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_application_other_documents' AND COLUMN_NAME = 'source_application_id');
SET @sqlstmt := IF(@exist = 0, 'ALTER TABLE `tbl_application_other_documents` ADD COLUMN `source_application_id` INT UNSIGNED NULL DEFAULT NULL, ADD COLUMN `source_document_id` INT UNSIGNED NULL DEFAULT NULL, ADD COLUMN `carried_forward_at` DATETIME NULL DEFAULT NULL', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;
