-- Migration 064: Admin user directory search performance

SET @db = DATABASE();

SET @idx_exists = (
  SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = @db AND table_name = 'tbl_users' AND index_name = 'idx_users_role_created'
);
SET @stmt = IF(@idx_exists = 0,
  'CREATE INDEX idx_users_role_created ON tbl_users (role, created_at DESC)',
  'SELECT 1'
);
PREPARE stmt FROM @stmt;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @idx_exists = (
  SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = @db AND table_name = 'tbl_user_profiles' AND index_name = 'idx_profiles_name'
);
SET @stmt = IF(@idx_exists = 0,
  'CREATE INDEX idx_profiles_name ON tbl_user_profiles (full_name(80))',
  'SELECT 1'
);
PREPARE stmt FROM @stmt;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
