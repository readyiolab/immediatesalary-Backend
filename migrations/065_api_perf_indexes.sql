-- API hot-path indexes (auth/me, dashboard, ownership checks)
-- Run: npm run migrate (or apply manually on production)

-- PAN workflow lookup: user_id ORDER BY id DESC LIMIT 1
ALTER TABLE `tbl_pan_verifications`
  ADD INDEX `idx_pan_user_id` (`user_id`, `id`);

-- Dashboard rejected-app lookup
ALTER TABLE `tbl_loan_applications`
  ADD INDEX `idx_loan_user_status_created` (`user_id`, `application_status`, `created_at`);

-- Reloan eligibility: closed count + defaulted lookup
ALTER TABLE `tbl_loan_applications`
  ADD INDEX `idx_loan_user_status` (`user_id`, `application_status`);

-- Settlement check on dashboard
ALTER TABLE `tbl_settlement_requests`
  ADD INDEX `idx_settlement_loan_status` (`loan_application_id`, `status`);
