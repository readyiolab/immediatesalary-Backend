-- Migration 175: Staff Queues, Case SLA, Collections & Activity Log Performance Indexes
-- Safe & Idempotent: Uses INFORMATION_SCHEMA checks before adding indexes

-- 1. Credit Manager Queue: Status + Updated At sort index (eliminates filesort)
SET @idx = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_loan_applications'
    AND INDEX_NAME = 'idx_la_cm_status_updated'
);
SET @sql = IF(
  @idx = 0,
  'ALTER TABLE `tbl_loan_applications` ADD INDEX `idx_la_cm_status_updated` (`credit_assigned_to`, `application_status`, `status_updated_at`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 2. Underwriter Queue: Status + Updated At sort index (eliminates filesort)
SET @idx = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_loan_applications'
    AND INDEX_NAME = 'idx_la_uw_status_updated'
);
SET @sql = IF(
  @idx = 0,
  'ALTER TABLE `tbl_loan_applications` ADD INDEX `idx_la_uw_status_updated` (`underwriter_assigned_to`, `application_status`, `status_updated_at`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 3. Operations Manager Queue: Status + Updated At sort index (eliminates filesort)
SET @idx = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_loan_applications'
    AND INDEX_NAME = 'idx_la_ops_status_updated'
);
SET @sql = IF(
  @idx = 0,
  'ALTER TABLE `tbl_loan_applications` ADD INDEX `idx_la_ops_status_updated` (`ops_assigned_to`, `application_status`, `status_updated_at`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 4. Telecaller Queue: Status + Updated At sort index (eliminates filesort)
SET @idx = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_loan_applications'
    AND INDEX_NAME = 'idx_la_tele_status_updated'
);
SET @sql = IF(
  @idx = 0,
  'ALTER TABLE `tbl_loan_applications` ADD INDEX `idx_la_tele_status_updated` (`assigned_to`, `application_status`, `status_updated_at`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 5. Case Management: Status + Assigned To Admin + Created At (accelerates case list & filter)
SET @idx = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_cases'
    AND INDEX_NAME = 'idx_cases_status_assigned_created'
);
SET @sql = IF(
  @idx = 0,
  'ALTER TABLE `tbl_cases` ADD INDEX `idx_cases_status_assigned_created` (`status`, `assigned_to_admin`, `created_at`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 6. Case SLA Breach & Auto-Escalation Index
SET @idx = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_cases'
    AND INDEX_NAME = 'idx_cases_sla_escalated'
);
SET @sql = IF(
  @idx = 0,
  'ALTER TABLE `tbl_cases` ADD INDEX `idx_cases_sla_escalated` (`status`, `sla_due_at`, `escalated_at`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 7. Repayments Collection Approvals Index (Screenshot verification queue)
SET @idx = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_repayments'
    AND INDEX_NAME = 'idx_rep_status_screenshot_created'
);
SET @sql = IF(
  @idx = 0,
  'ALTER TABLE `tbl_repayments` ADD INDEX `idx_rep_status_screenshot_created` (`status`, `screenshot_path`(191), `created_at`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 8. User Activity Logs Query Optimization
SET @idx = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_user_activity_logs'
    AND INDEX_NAME = 'idx_ual_user_activity_created'
);
SET @sql = IF(
  @idx = 0,
  'ALTER TABLE `tbl_user_activity_logs` ADD INDEX `idx_ual_user_activity_created` (`user_id`, `activity_type`, `created_at`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
