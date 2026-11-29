-- Admin list, telecaller dashboard, and KYC lookups at ~500+ customers (safe re-run)

SET @idx_call_logs_app = (
  SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE()
    AND table_name = 'tbl_call_logs'
    AND index_name = 'idx_call_logs_app_id'
);
SET @sql_call = IF(
  @idx_call_logs_app = 0,
  'CREATE INDEX idx_call_logs_app_id ON tbl_call_logs (application_id, id)',
  'SELECT 1'
);
PREPARE stmt_call FROM @sql_call;
EXECUTE stmt_call;
DEALLOCATE PREPARE stmt_call;

SET @idx_users_role_created = (
  SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE()
    AND table_name = 'tbl_users'
    AND index_name = 'idx_users_role_created'
);
SET @sql_users = IF(
  @idx_users_role_created = 0,
  'CREATE INDEX idx_users_role_created ON tbl_users (role, created_at)',
  'SELECT 1'
);
PREPARE stmt_users FROM @sql_users;
EXECUTE stmt_users;
DEALLOCATE PREPARE stmt_users;

SET @idx_la_status_assigned = (
  SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE()
    AND table_name = 'tbl_loan_applications'
    AND index_name = 'idx_la_status_assigned'
);
SET @sql_la = IF(
  @idx_la_status_assigned = 0,
  'CREATE INDEX idx_la_status_assigned ON tbl_loan_applications (application_status, assigned_to)',
  'SELECT 1'
);
PREPARE stmt_la FROM @sql_la;
EXECUTE stmt_la;
DEALLOCATE PREPARE stmt_la;

SET @idx_steps_status_user = (
  SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE()
    AND table_name = 'tbl_application_steps'
    AND index_name = 'idx_steps_status_user'
);
SET @sql_steps = IF(
  @idx_steps_status_user = 0,
  'CREATE INDEX idx_steps_status_user ON tbl_application_steps (step_status, user_id)',
  'SELECT 1'
);
PREPARE stmt_steps FROM @sql_steps;
EXECUTE stmt_steps;
DEALLOCATE PREPARE stmt_steps;
