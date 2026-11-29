-- Denormalized UAN on loan applications (written after Digitap employment verify).
-- Without this column, verify succeeds but logs: Unknown column 'uan' in 'field list'.
-- Canonical history remains in tbl_uan_verifications.

SET @col = (
  SELECT COUNT(*)
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_loan_applications'
    AND COLUMN_NAME = 'uan'
);
SET @sql = IF(
  @col = 0,
  'ALTER TABLE `tbl_loan_applications` ADD COLUMN `uan` VARCHAR(12) NULL DEFAULT NULL COMMENT ''EPFO UAN from employment verify''',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- Backfill latest successful UAN per application
UPDATE tbl_loan_applications la
INNER JOIN (
  SELECT uv.application_id, uv.uan
  FROM tbl_uan_verifications uv
  INNER JOIN (
    SELECT application_id, MAX(id) AS max_id
    FROM tbl_uan_verifications
    WHERE uan IS NOT NULL AND TRIM(uan) <> '' AND status = 'success'
    GROUP BY application_id
  ) latest ON latest.max_id = uv.id
) src ON src.application_id = la.id
SET la.uan = src.uan
WHERE la.uan IS NULL OR la.uan = '';
