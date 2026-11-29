-- Migration 056: Admin applications list — filters, joins, status counts

ALTER TABLE tbl_loan_applications
  ADD INDEX idx_la_status_created (application_status, created_at),
  ADD INDEX idx_la_assigned_status (assigned_to, application_status);

ALTER TABLE tbl_call_logs
  ADD INDEX idx_cl_app_id (application_id, id);

ALTER TABLE tbl_admin_activity_logs
  ADD INDEX idx_aal_target (target_table, target_id, id);
