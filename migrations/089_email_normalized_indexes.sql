-- Migration 089: Normalized email columns for indexed login/lookup
-- STORED generated columns stay in sync on write; unique indexes enable O(log n) email login

-- tbl_users.email_normalized
SET @col = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_users'
    AND COLUMN_NAME = 'email_normalized'
);
SET @sql = IF(
  @col = 0,
  'ALTER TABLE `tbl_users`
     ADD COLUMN `email_normalized` VARCHAR(255)
       GENERATED ALWAYS AS (NULLIF(LOWER(TRIM(`email`)), \'\')) STORED',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @idx = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_users'
    AND INDEX_NAME = 'uk_users_email_normalized'
);
SET @sql = IF(
  @idx = 0,
  'ALTER TABLE `tbl_users` ADD UNIQUE INDEX `uk_users_email_normalized` (`email_normalized`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_user_profiles.personal_email_normalized
SET @col = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_user_profiles'
    AND COLUMN_NAME = 'personal_email_normalized'
);
SET @sql = IF(
  @col = 0,
  'ALTER TABLE `tbl_user_profiles`
     ADD COLUMN `personal_email_normalized` VARCHAR(255)
       GENERATED ALWAYS AS (NULLIF(LOWER(TRIM(`personal_email`)), \'\')) STORED',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @idx = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_user_profiles'
    AND INDEX_NAME = 'uk_profiles_personal_email_normalized'
);
SET @sql = IF(
  @idx = 0,
  'ALTER TABLE `tbl_user_profiles` ADD UNIQUE INDEX `uk_profiles_personal_email_normalized` (`personal_email_normalized`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
