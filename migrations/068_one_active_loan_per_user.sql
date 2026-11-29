-- At most one non-terminal loan application per user (MySQL 8+ functional unique index)
-- Safe on RDS: avoids STORED generated column (table rebuild + FK revalidation issues)

SET @db := DATABASE();

SET FOREIGN_KEY_CHECKS = 0;

-- 1) Cancel duplicate active applications (keep disbursed loan if present, else newest id)
UPDATE tbl_loan_applications la
INNER JOIN (
  SELECT
    user_id,
    CAST(SUBSTRING_INDEX(GROUP_CONCAT(
      id ORDER BY
        CASE WHEN application_status = 'disbursed' THEN 0 ELSE 1 END,
        CASE WHEN application_status = 'disbursed' THEN id END ASC,
        id DESC
    ), ',', 1) AS UNSIGNED) AS keep_id
  FROM tbl_loan_applications
  WHERE application_status NOT IN ('closed', 'rejected', 'cancelled', 'offer_rejected', 'defaulted')
  GROUP BY user_id
  HAVING COUNT(*) > 1
) d ON la.user_id = d.user_id
  AND la.id <> d.keep_id
  AND la.application_status NOT IN ('closed', 'rejected', 'cancelled', 'offer_rejected', 'defaulted')
SET
  la.application_status = 'cancelled',
  la.customer_status = 'cancelled',
  la.updated_at = CURRENT_TIMESTAMP;

-- 2) Drop partial column from a failed prior run (if any)
SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'tbl_loan_applications' AND COLUMN_NAME = 'active_user_slot') > 0,
  'ALTER TABLE `tbl_loan_applications` DROP COLUMN `active_user_slot`',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 3) Functional unique index — no extra column, no full table rebuild for STORED generated col
SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.STATISTICS
   WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'tbl_loan_applications' AND INDEX_NAME = 'uk_loan_app_one_active_per_user') = 0,
  "CREATE UNIQUE INDEX `uk_loan_app_one_active_per_user` ON `tbl_loan_applications` (
    (CASE
      WHEN `application_status` NOT IN ('closed', 'rejected', 'cancelled', 'offer_rejected', 'defaulted')
      THEN `user_id`
      ELSE NULL
    END)
  )",
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET FOREIGN_KEY_CHECKS = 1;
