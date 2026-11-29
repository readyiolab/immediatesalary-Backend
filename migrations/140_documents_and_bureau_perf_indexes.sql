-- Migration 140: Documents Section & Bureau Report Performance Covering Indexes
-- Covers queries executed when viewing Documents, Bank Data (AA), and CIBIL tabs.
-- Safe to re-run: checks information_schema.TABLES and information_schema.STATISTICS before adding any index.

-- 1. tbl_residence_proofs: loan_application_id + created_at
SET @tbl_exists = (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_residence_proofs'
);
SET @idx_exists = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_residence_proofs'
    AND INDEX_NAME = 'idx_rp_loan_app_created'
);
SET @sql = IF(
  @tbl_exists > 0 AND @idx_exists = 0,
  'ALTER TABLE `tbl_residence_proofs` ADD INDEX `idx_rp_loan_app_created` (`loan_application_id`, `created_at`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 2. tbl_bank_statements: loan_application_id + created_at + id
SET @tbl_exists = (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_bank_statements'
);
SET @idx_exists = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_bank_statements'
    AND INDEX_NAME = 'idx_bs_loan_app_created'
);
SET @sql = IF(
  @tbl_exists > 0 AND @idx_exists = 0,
  'ALTER TABLE `tbl_bank_statements` ADD INDEX `idx_bs_loan_app_created` (`loan_application_id`, `created_at`, `id`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 3. tbl_salary_slips: loan_application_id + created_at + id
SET @tbl_exists = (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_salary_slips'
);
SET @idx_exists = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_salary_slips'
    AND INDEX_NAME = 'idx_ss_loan_app_created'
);
SET @sql = IF(
  @tbl_exists > 0 AND @idx_exists = 0,
  'ALTER TABLE `tbl_salary_slips` ADD INDEX `idx_ss_loan_app_created` (`loan_application_id`, `created_at`, `id`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 4. tbl_esign_documents: loan_application_id + created_at + id
SET @tbl_exists = (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_esign_documents'
);
SET @idx_exists = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_esign_documents'
    AND INDEX_NAME = 'idx_ed_loan_app_created'
);
SET @sql = IF(
  @tbl_exists > 0 AND @idx_exists = 0,
  'ALTER TABLE `tbl_esign_documents` ADD INDEX `idx_ed_loan_app_created` (`loan_application_id`, `created_at`, `id`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 5. tbl_application_other_documents: loan_application_id + created_at + id
SET @tbl_exists = (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_application_other_documents'
);
SET @idx_exists = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_application_other_documents'
    AND INDEX_NAME = 'idx_other_docs_loan_app_created'
);
SET @sql = IF(
  @tbl_exists > 0 AND @idx_exists = 0,
  'ALTER TABLE `tbl_application_other_documents` ADD INDEX `idx_other_docs_loan_app_created` (`loan_application_id`, `created_at`, `id`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 6. tbl_document_remarks: loan_application_id + id
SET @tbl_exists = (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_document_remarks'
);
SET @idx_exists = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_document_remarks'
    AND INDEX_NAME = 'idx_doc_remarks_app_id'
);
SET @sql = IF(
  @tbl_exists > 0 AND @idx_exists = 0,
  'ALTER TABLE `tbl_document_remarks` ADD INDEX `idx_doc_remarks_app_id` (`loan_application_id`, `id`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 7. tbl_cibil_reports: user_id + loan_application_id + provider_result_code + id
SET @tbl_exists = (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_cibil_reports'
);
SET @idx_exists = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_cibil_reports'
    AND INDEX_NAME = 'idx_cibil_user_app_res_id'
);
SET @sql = IF(
  @tbl_exists > 0 AND @idx_exists = 0,
  'ALTER TABLE `tbl_cibil_reports` ADD INDEX `idx_cibil_user_app_res_id` (`user_id`, `loan_application_id`, `provider_result_code`, `id`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 8. tbl_aa_consent_sessions: loan_application_id + id
SET @tbl_exists = (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_aa_consent_sessions'
);
SET @idx_exists = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_aa_consent_sessions'
    AND INDEX_NAME = 'idx_aa_consent_app_id'
);
SET @sql = IF(
  @tbl_exists > 0 AND @idx_exists = 0,
  'ALTER TABLE `tbl_aa_consent_sessions` ADD INDEX `idx_aa_consent_app_id` (`loan_application_id`, `id`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
