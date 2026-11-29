-- Migration 194: allow reversing an approved collection punch so MIS can
-- drop duplicate / orphan cash receipts (status → reversed → is_valid = 0).

SET @col_type := (
  SELECT COLUMN_TYPE
  FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_collection_punches'
    AND COLUMN_NAME = 'status'
);

SET @needs_alter := (
  SELECT IF(
    @col_type IS NOT NULL AND @col_type NOT LIKE '%reversed%',
    1,
    0
  )
);

SET @sql := IF(
  @needs_alter = 1,
  "ALTER TABLE `tbl_collection_punches`
     MODIFY COLUMN `status`
     ENUM('draft','pending_approval','approved','rejected','reversed')
     NOT NULL DEFAULT 'pending_approval'",
  'SELECT 1'
);

PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
