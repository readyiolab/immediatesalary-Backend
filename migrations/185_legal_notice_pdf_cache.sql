-- 185: Cache generated legal-notice PDFs to avoid Chrome/Puppeteer on every download/send

SET @col := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_legal_notices'
    AND COLUMN_NAME = 'pdf_blob'
);
SET @sql := IF(
  @col = 0,
  'ALTER TABLE `tbl_legal_notices` ADD COLUMN `pdf_blob` MEDIUMBLOB NULL COMMENT ''Cached branded PDF bytes'' AFTER `snapshot_json`',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col2 := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_legal_notices'
    AND COLUMN_NAME = 'pdf_generated_at'
);
SET @sql2 := IF(
  @col2 = 0,
  'ALTER TABLE `tbl_legal_notices` ADD COLUMN `pdf_generated_at` DATETIME NULL COMMENT ''When pdf_blob was generated'' AFTER `pdf_blob`',
  'SELECT 1'
);
PREPARE stmt2 FROM @sql2;
EXECUTE stmt2;
DEALLOCATE PREPARE stmt2;
