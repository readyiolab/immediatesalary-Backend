-- Duplicate bank-reference check on punch: (bank_reference_no = ? OR utr_number = ?)
-- bank_reference_no is already indexed (idx_disb_bank_ref, 079); add utr_number so both sides use an index.

SET @idx = (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_disbursements' AND INDEX_NAME = 'idx_disb_utr');
SET @sql = IF(@idx = 0, 'ALTER TABLE `tbl_disbursements` ADD INDEX `idx_disb_utr` (`utr_number`)', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @idx = (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_disbursements' AND INDEX_NAME = 'idx_disb_bank_ref');
SET @sql = IF(@idx = 0, 'ALTER TABLE `tbl_disbursements` ADD INDEX `idx_disb_bank_ref` (`bank_reference_no`)', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
