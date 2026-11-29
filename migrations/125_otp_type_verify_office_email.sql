-- Staff office-email OTP uses otp_type = 'verify_office_email'.
-- Original ENUM did not include that value; MySQL non-strict mode stored ''
-- so send-office-otp returned 200 but verify-office-otp never found a row.
-- VARCHAR keeps existing types (including any extras such as crif_consent).

ALTER TABLE `tbl_otps`
  MODIFY COLUMN `otp_type` VARCHAR(64) NOT NULL;
