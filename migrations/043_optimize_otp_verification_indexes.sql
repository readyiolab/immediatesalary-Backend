-- OTP verification performance indexes
-- Speeds up login/register OTP verification lookup by identifier + status + expiry

ALTER TABLE `tbl_otps`
  ADD INDEX `idx_otp_mobile_active` (`otp_type`, `mobile`, `is_used`, `expires_at`, `id`),
  ADD INDEX `idx_otp_email_active` (`otp_type`, `email`, `is_used`, `expires_at`, `id`);

