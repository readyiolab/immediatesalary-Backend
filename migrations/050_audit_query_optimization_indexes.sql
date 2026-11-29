-- Migration 050: Query Optimization Indexes (from Backend Audit)
-- Targets the most expensive query patterns identified during the performance audit.

-- 1. getAllLoanApplications: The 12-join monster query filters/sorts on these columns
--    Covers: WHERE application_status = ? AND assigned_to = ? ORDER BY created_at
ALTER TABLE tbl_loan_applications 
  ADD INDEX idx_status_assigned_created (application_status, assigned_to, created_at);

-- 2. autoAssignApplications: Finds unassigned apps by status
--    Covers: WHERE (assigned_to IS NULL OR assigned_to = 0) AND application_status = ?
ALTER TABLE tbl_loan_applications 
  ADD INDEX idx_unassigned_apps (assigned_to, application_status, created_at);

-- 3. getUserActivityLogs: Stats aggregation scans full table
--    Covers: GROUP BY activity_type with date filters
ALTER TABLE tbl_user_activity_logs 
  ADD INDEX idx_activity_type_created (activity_type, created_at);

-- 4. getActivityLogs (admin): Filters by admin_id + action_type + date range
ALTER TABLE tbl_admin_activity_logs 
  ADD INDEX idx_admin_action_created (admin_id, action_type, created_at);

-- 5. Admin activity logs: Target lookup for application history
--    Covers: WHERE target_table = ? AND target_id = ?
ALTER TABLE tbl_admin_activity_logs 
  ADD INDEX idx_target_lookup (target_table, target_id, created_at);

-- 6. Call logs: Application-level call history lookup
ALTER TABLE tbl_call_logs 
  ADD INDEX idx_call_app_id (application_id, created_at);

-- 7. Loan applications: Faster user-level lookups for getUserDetails
ALTER TABLE tbl_loan_applications 
  ADD INDEX idx_user_created (user_id, created_at DESC);

-- 8. Application steps: Bulk fetches by user_id array (getUsersInProgress)
ALTER TABLE tbl_application_steps 
  ADD INDEX idx_steps_user_status (user_id, step_status, step_order);

-- 9. Repayments: Dashboard stats query
ALTER TABLE tbl_repayments 
  ADD INDEX idx_repayment_status (status, loan_application_id);
