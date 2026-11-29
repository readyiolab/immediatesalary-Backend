-- Customer credit / re-loan policy fields on profile

SET @db := DATABASE();

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'tbl_user_profiles' AND COLUMN_NAME = 'credit_risk_status') = 0,
  "ALTER TABLE `tbl_user_profiles`
    ADD COLUMN `credit_risk_status` ENUM('clear','greylist','blocked') NOT NULL DEFAULT 'clear' AFTER `eligibility_status`,
    ADD COLUMN `reloan_blocked_until` DATETIME NULL DEFAULT NULL AFTER `credit_risk_status`,
    ADD COLUMN `reloan_block_reason` VARCHAR(255) NULL DEFAULT NULL AFTER `reloan_blocked_until`,
    ADD COLUMN `eligible_for_reloan` TINYINT(1) NOT NULL DEFAULT 1 AFTER `reloan_block_reason`",
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
