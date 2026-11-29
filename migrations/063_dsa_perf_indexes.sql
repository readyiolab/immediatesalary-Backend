-- Migration 063: DSA module query performance

SET @db = DATABASE();

SET @idx_exists = (
  SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = @db AND table_name = 'tbl_commission_entries' AND index_name = 'idx_comm_dsa_created'
);
SET @stmt = IF(@idx_exists = 0,
  'CREATE INDEX idx_comm_dsa_created ON tbl_commission_entries (dsa_admin_id, created_at, status)',
  'SELECT 1'
);
PREPARE stmt FROM @stmt;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @idx_exists = (
  SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = @db AND table_name = 'tbl_dsa_leads' AND index_name = 'idx_dsa_leads_created'
);
SET @stmt = IF(@idx_exists = 0,
  'CREATE INDEX idx_dsa_leads_created ON tbl_dsa_leads (dsa_admin_id, created_at DESC)',
  'SELECT 1'
);
PREPARE stmt FROM @stmt;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @idx_exists = (
  SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = @db AND table_name = 'tbl_admins' AND index_name = 'idx_admins_branch_status'
);
SET @stmt = IF(@idx_exists = 0,
  'CREATE INDEX idx_admins_branch_status ON tbl_admins (branch_id, status)',
  'SELECT 1'
);
PREPARE stmt FROM @stmt;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
