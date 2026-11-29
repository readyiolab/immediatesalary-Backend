-- 142: Credit Managers are assigned on final submit only; drafts wait for Super Admin.
-- Records the role of whoever made each credit allocation change.
-- Safe to re-run.

UPDATE `tbl_loan_applications`
SET `credit_assigned_to` = NULL, `credit_assigned_at` = NULL
WHERE `application_status` = 'draft'
  AND `credit_assigned_to` IS NOT NULL;

SET @col_exists := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_credit_allocation_history'
    AND COLUMN_NAME = 'actor_role'
);
SET @sql := IF(
  @col_exists = 0,
  'ALTER TABLE `tbl_credit_allocation_history` ADD COLUMN `actor_role` VARCHAR(50) DEFAULT NULL AFTER `assigned_by`',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
