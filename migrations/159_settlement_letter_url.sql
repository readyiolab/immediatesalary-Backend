-- Store the settlement letter PDF so staff can open it after the loan is settled.

SET @exist := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_loan_applications'
    AND COLUMN_NAME = 'settlement_letter_url'
);
SET @sqlstmt := IF(
  @exist = 0,
  'ALTER TABLE `tbl_loan_applications` ADD COLUMN `settlement_letter_url` VARCHAR(512) NULL DEFAULT NULL AFTER `noc_url`',
  'SELECT 1'
);
PREPARE stmt FROM @sqlstmt;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
