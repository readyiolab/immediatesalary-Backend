-- Migration 062: Blacklist list sort + dashboard user activity counts

SET @db = DATABASE();

-- Blacklist table: fast ORDER BY blacklisted_at DESC
SET @idx_exists = (
  SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = @db AND table_name = 'tbl_blacklisted_customers' AND index_name = 'idx_blacklisted_at'
);
SET @stmt = IF(@idx_exists = 0,
  'CREATE INDEX idx_blacklisted_at ON tbl_blacklisted_customers (blacklisted_at DESC)',
  'SELECT 1'
);
PREPARE stmt FROM @stmt;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- Dashboard: monthly active users filter on tbl_users
SET @idx_exists = (
  SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = @db AND table_name = 'tbl_users' AND index_name = 'idx_users_role_last_login'
);
SET @stmt = IF(@idx_exists = 0,
  'CREATE INDEX idx_users_role_last_login ON tbl_users (role, last_login)',
  'SELECT 1'
);
PREPARE stmt FROM @stmt;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
