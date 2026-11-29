-- 151: track when an application's status last changed.
-- status_updated_at moves only when application_status changes (set by db.update in config/database.js),
-- unlike updated_at which also moves on locks, call logs and edits.
-- The admin applications list sorts by it so recently progressed cases show first.
-- Must run before deploying the backend that writes status_updated_at.

SET @col_exists := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_loan_applications' AND COLUMN_NAME = 'status_updated_at'
);
SET @sql := IF(
  @col_exists = 0,
  'ALTER TABLE `tbl_loan_applications` ADD COLUMN `status_updated_at` DATETIME NULL DEFAULT CURRENT_TIMESTAMP AFTER `application_status`',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- Backfill from status history and stage timestamps. updated_at = updated_at keeps ON UPDATE from firing.
UPDATE `tbl_loan_applications` la
LEFT JOIN (
  SELECT loan_application_id, MAX(created_at) AS last_change
  FROM `tbl_loan_status_history`
  GROUP BY loan_application_id
) h ON h.loan_application_id = la.id
SET la.status_updated_at = GREATEST(
      COALESCE(h.last_change, la.created_at),
      COALESCE(la.submitted_at, la.created_at),
      COALESCE(la.approved_at, la.created_at),
      COALESCE(la.disbursed_at, la.created_at),
      COALESCE(la.closed_at, la.created_at),
      COALESCE(la.rejected_at, la.created_at)
    ),
    la.updated_at = la.updated_at;

SET @idx_exists := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_loan_applications' AND INDEX_NAME = 'idx_la_status_updated_at'
);
SET @sql := IF(
  @idx_exists = 0,
  'ALTER TABLE `tbl_loan_applications` ADD INDEX `idx_la_status_updated_at` (`status_updated_at`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @idx_exists := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_loan_applications' AND INDEX_NAME = 'idx_la_status_status_updated'
);
SET @sql := IF(
  @idx_exists = 0,
  'ALTER TABLE `tbl_loan_applications` ADD INDEX `idx_la_status_status_updated` (`application_status`, `status_updated_at`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
