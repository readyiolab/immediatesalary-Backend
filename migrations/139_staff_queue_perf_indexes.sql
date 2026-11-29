-- Migration 139: Staff Queue Performance Covering Indexes
-- Covers queries executed by Credit Managers, Underwriters, and Operations Managers
-- listing applications filtered by assigned staff member and status, sorted by created_at DESC.
-- Safe to re-run: skips indexes that already exist.

-- 1. Credit Manager queue: credit_assigned_to + application_status + created_at + id
SET @idx = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_loan_applications'
    AND INDEX_NAME = 'idx_la_cm_status_created'
);
SET @sql = IF(
  @idx = 0,
  'ALTER TABLE `tbl_loan_applications` ADD INDEX `idx_la_cm_status_created` (`credit_assigned_to`, `application_status`, `created_at`, `id`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 2. Underwriter queue: underwriter_assigned_to + application_status + created_at + id
SET @idx = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_loan_applications'
    AND INDEX_NAME = 'idx_la_uw_status_created'
);
SET @sql = IF(
  @idx = 0,
  'ALTER TABLE `tbl_loan_applications` ADD INDEX `idx_la_uw_status_created` (`underwriter_assigned_to`, `application_status`, `created_at`, `id`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 3. Operations queue: ops_assigned_to + application_status + created_at + id
SET @idx = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_loan_applications'
    AND INDEX_NAME = 'idx_la_ops_status_created'
);
SET @sql = IF(
  @idx = 0,
  'ALTER TABLE `tbl_loan_applications` ADD INDEX `idx_la_ops_status_created` (`ops_assigned_to`, `application_status`, `created_at`, `id`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
