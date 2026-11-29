-- Easebuzz customer full/part collection: txn_type + settings keys
-- Safe to re-run

-- Expand payment transaction types for part payments via Easebuzz
SET @col_type = (
  SELECT COLUMN_TYPE FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_payment_transactions'
    AND COLUMN_NAME = 'txn_type'
);
SET @needs_alter = IF(
  @col_type IS NOT NULL AND @col_type NOT LIKE '%part_payment%',
  1, 0
);
SET @sql = IF(
  @needs_alter = 1,
  'ALTER TABLE `tbl_payment_transactions` MODIFY COLUMN `txn_type` enum(''mandate_auth'',''auto_debit'',''one_time'',''part_payment'') NOT NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- Seed Easebuzz merchant key/salt settings (empty = use env fallback)
INSERT INTO `tbl_settings` (`setting_key`, `setting_value`, `setting_type`, `setting_group`, `description`, `is_public`)
VALUES
  ('easebuzz_merchant_key', '', 'string', 'easebuzz', 'Easebuzz Merchant Key (overrides EASEBUZZ_MERCHANT_KEY when set)', 0),
  ('easebuzz_merchant_salt', '', 'string', 'easebuzz', 'Easebuzz Merchant Salt (overrides EASEBUZZ_MERCHANT_SALT when set)', 0)
ON DUPLICATE KEY UPDATE
  `description` = VALUES(`description`),
  `setting_group` = VALUES(`setting_group`);
