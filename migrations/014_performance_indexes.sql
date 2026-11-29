-- Migration: Add Missing Performance Indexes
-- Fixes extreme slowness in Dashboard, Application List, and Lock/Unlock operations.

-- 1. Index for stale lock clearing (Critical for lock/unlock performance)
ALTER TABLE `tbl_loan_applications` ADD INDEX `idx_locked_at` (`locked_at`);

-- 2. Indexes for application list filtering
ALTER TABLE `tbl_loan_applications` ADD INDEX `idx_application_status` (`application_status`);
ALTER TABLE `tbl_loan_applications` ADD INDEX `idx_assigned_to` (`assigned_to`);
ALTER TABLE `tbl_loan_applications` ADD INDEX `idx_submitted_at` (`submitted_at`);

-- 3. Indexes for video declaration review
ALTER TABLE `tbl_video_declarations` ADD INDEX `idx_vd_status` (`status`);
ALTER TABLE `tbl_video_declarations` ADD INDEX `idx_vd_loan_app_id` (`loan_application_id`);

-- 4. Indexes for repayments and collections
ALTER TABLE `tbl_repayments` ADD INDEX `idx_repayment_status` (`status`);
ALTER TABLE `tbl_repayments` ADD INDEX `idx_repayment_due_date` (`due_date`);

-- 5. Indexes for activity logs and telemetry
ALTER TABLE `tbl_admin_activity_logs` ADD INDEX `idx_activity_admin_id` (`admin_id`);
ALTER TABLE `tbl_admin_activity_logs` ADD INDEX `idx_activity_created_at` (`created_at`);

-- 6. Indexes for call logs (Critical for detail review performance)
ALTER TABLE `tbl_call_logs` ADD INDEX `idx_call_logs_app_id` (`application_id`);
ALTER TABLE `tbl_call_logs` ADD INDEX `idx_call_logs_created_at` (`created_at`);

-- 7. Indexes for user management
ALTER TABLE `tbl_users` ADD INDEX `idx_user_role` (`role`);
ALTER TABLE `tbl_users` ADD INDEX `idx_user_status` (`status`);
