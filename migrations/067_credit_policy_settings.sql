-- Default credit / re-loan policy settings (super admin editable)

INSERT INTO `tbl_settings` (`setting_key`, `setting_value`, `setting_type`, `setting_group`, `description`, `is_public`)
VALUES
  ('credit_min_cibil_first_time', '600', 'number', 'credit_policy', 'Minimum CIBIL score for first-time borrowers', 0),
  ('credit_min_cibil_repeat', '650', 'number', 'credit_policy', 'Minimum CIBIL score for repeat borrowers (closed loan)', 0),
  ('credit_cibil_max_age_days', '90', 'number', 'credit_policy', 'Max age of CIBIL report before refresh required', 0),
  ('credit_reject_cool_off_days', '90', 'number', 'credit_policy', 'Days after rejection before re-apply', 0),
  ('credit_settlement_cool_off_months', '12', 'number', 'credit_policy', 'Months after internal settlement before re-apply', 0),
  ('credit_settlement_blacklist_waiver_pct', '15', 'number', 'credit_policy', 'Settlement waiver % that triggers auto-blacklist', 0),
  ('credit_default_cool_off_months', '24', 'number', 'credit_policy', 'Months block after loan defaulted', 0),
  ('credit_max_bureau_overdue', '50000', 'number', 'credit_policy', 'Max bureau overdue amount (INR) to allow apply', 0),
  ('credit_max_bureau_dpd', '30', 'number', 'credit_policy', 'Max bureau DPD days to allow apply', 0),
  ('credit_notify_email', '1', 'boolean', 'credit_policy', 'Send email when credit block applied', 0),
  ('credit_notify_sms', '1', 'boolean', 'credit_policy', 'Send SMS when credit block applied', 0),
  ('credit_notify_cooloff_end', '1', 'boolean', 'credit_policy', 'Send email when cool-off ends and user can re-apply', 0)
ON DUPLICATE KEY UPDATE
  `description` = VALUES(`description`),
  `setting_group` = VALUES(`setting_group`);
