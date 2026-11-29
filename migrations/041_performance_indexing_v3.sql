-- Migration: Performance Indexing V3
-- Fixes extreme slowness in Application Details fetch and History logs.

-- 1. Critical Index for Application History (Activity Logs)
ALTER TABLE `tbl_admin_activity_logs` ADD INDEX `idx_target_lookup` (`target_table`, `target_id`);

-- 2. Indexes for Foreign Key lookups in Detail Fetch
ALTER TABLE `tbl_disbursal_bank_details` ADD INDEX `idx_dbd_user_id` (`user_id`);
ALTER TABLE `tbl_selfie_uploads` ADD INDEX `idx_selfie_user_id` (`user_id`);
ALTER TABLE `tbl_salary_slips` ADD INDEX `idx_salary_slips_app_id` (`loan_application_id`);

-- 3. Optimization for Login & Session lookup
ALTER TABLE `tbl_admins` ADD INDEX `idx_admin_role_id` (`role_id`);
