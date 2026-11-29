-- Track last incomplete-application reminder email (daily cron)
ALTER TABLE `tbl_loan_applications`
  ADD COLUMN `last_incomplete_reminder_at` DATETIME NULL DEFAULT NULL
  AFTER `updated_at`;

CREATE INDEX `idx_incomplete_reminder`
  ON `tbl_loan_applications` (`application_status`, `last_incomplete_reminder_at`, `created_at`);
