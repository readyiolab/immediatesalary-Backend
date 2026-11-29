-- 112: Disbursal sheet list / eligibility performance indexes

-- Eligibility NOT EXISTS: lookup by application then sheet/status
SET @idx := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_disbursements'
    AND INDEX_NAME = 'idx_disb_app_sheet_status'
);
SET @sql := IF(
  @idx = 0,
  'ALTER TABLE `tbl_disbursements` ADD INDEX `idx_disb_app_sheet_status` (`loan_application_id`, `sheet_status`, `status`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- Latest video subquery: ORDER BY id DESC LIMIT 1 per application
SET @idx := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_video_declarations'
    AND INDEX_NAME = 'idx_vd_app_id'
);
SET @sql := IF(
  @idx = 0,
  'ALTER TABLE `tbl_video_declarations` ADD INDEX `idx_vd_app_id` (`loan_application_id`, `id`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- Eligible list filter + ORDER BY created_at
SET @idx := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_loan_applications'
    AND INDEX_NAME = 'idx_la_status_mandate_created'
);
SET @sql := IF(
  @idx = 0,
  'ALTER TABLE `tbl_loan_applications` ADD INDEX `idx_la_status_mandate_created` (`application_status`, `mandate_status`, `created_at`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- Batched reference_check enrichment for page application IDs
SET @idx := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_reference_details'
    AND INDEX_NAME = 'idx_ref_app_verification'
);
SET @sql := IF(
  @idx = 0,
  'ALTER TABLE `tbl_reference_details` ADD INDEX `idx_ref_app_verification` (`loan_application_id`, `verification_status`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
