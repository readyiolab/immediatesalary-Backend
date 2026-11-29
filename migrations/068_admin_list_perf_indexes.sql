-- Admin loan applications list + counts (reduce 600ms+ DB time)
-- Run: npm run migrate

-- Last call log per application (was correlated subquery per row)
ALTER TABLE `tbl_call_logs`
  ADD INDEX `idx_call_logs_app_id` (`application_id`, `id`);

-- Filter/sort on admin applications grid
ALTER TABLE `tbl_loan_applications`
  ADD INDEX `idx_loan_status_created` (`application_status`, `created_at`);

ALTER TABLE `tbl_loan_applications`
  ADD INDEX `idx_loan_assigned_status` (`assigned_to`, `application_status`);

-- Repeat-customer EXISTS (user_id + status + created_at)
-- idx_loan_user_status_created from 065 may exist; this complements status-only counts
ALTER TABLE `tbl_loan_applications`
  ADD INDEX `idx_loan_status_only` (`application_status`);

-- Role-based status filter (credit manager / telecaller views)
ALTER TABLE `tbl_role_status_access`
  ADD INDEX `idx_role_status_view` (`role_id`, `can_view`, `status_code`);
