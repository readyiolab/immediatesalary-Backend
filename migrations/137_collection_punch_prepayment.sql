-- Allow prepayment / foreclosure close via collection punch
SET @col_type := (
  SELECT COLUMN_TYPE
  FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_collection_punches'
    AND COLUMN_NAME = 'collection_type'
);
SET @needs_alter := (
  SELECT IF(
    @col_type IS NOT NULL AND @col_type NOT LIKE '%prepayment%',
    1,
    0
  )
);
SET @sql := IF(
  @needs_alter = 1,
  "ALTER TABLE `tbl_collection_punches`
     MODIFY COLUMN `collection_type`
     ENUM('full_payment','part_payment','settlement','prepayment')
     NOT NULL DEFAULT 'full_payment'",
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
