-- Collection executives get their own loan owner column so allocation
-- does not overwrite tbl_loan_applications.assigned_to (telecaller owner).

SET @col = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_loan_applications'
    AND COLUMN_NAME = 'collection_assigned_to'
);
SET @sql = IF(
  @col = 0,
  'ALTER TABLE `tbl_loan_applications` ADD COLUMN `collection_assigned_to` INT UNSIGNED NULL AFTER `assigned_to`',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @idx = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_loan_applications'
    AND INDEX_NAME = 'idx_loan_collection_assigned'
);
SET @sql = IF(
  @idx = 0,
  'ALTER TABLE `tbl_loan_applications` ADD INDEX `idx_loan_collection_assigned` (`collection_assigned_to`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @idx = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_collection_followups'
    AND INDEX_NAME = 'idx_cf_next_follow_up'
);
SET @sql = IF(
  @idx = 0,
  'ALTER TABLE `tbl_collection_followups` ADD INDEX `idx_cf_next_follow_up` (`next_follow_up_date`, `follow_up_status`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @idx = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_collection_ptp'
    AND INDEX_NAME = 'idx_ptp_status_date'
);
SET @sql = IF(
  @idx = 0,
  'ALTER TABLE `tbl_collection_ptp` ADD INDEX `idx_ptp_status_date` (`ptp_status`, `promise_date`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

INSERT INTO `tbl_roles` (`role_code`, `role_name`, `description`, `is_active`)
SELECT 'collection_executive', 'Collection Executive', 'Works the collection queue for one collection manager.', 1
FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM `tbl_roles` WHERE `role_code` = 'collection_executive');

INSERT INTO `tbl_roles` (`role_code`, `role_name`, `description`, `is_active`)
SELECT 'org_admin', 'Admin', 'View-only access to staff users and role management.', 1
FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM `tbl_roles` WHERE `role_code` = 'org_admin');
