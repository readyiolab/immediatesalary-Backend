-- Lead ID mandatory; remove unused application_number (BL…) from tbl_loan_applications.
-- Public identity is lead_id (pre-LAN) and loan_account_number (post-issue).

-- 1) Backfill missing lead_id with values that won't collide with LM###### sequence
UPDATE `tbl_loan_applications`
SET `lead_id` = CONCAT('LMLEG', LPAD(`id`, 8, '0'))
WHERE `lead_id` IS NULL OR TRIM(`lead_id`) = '';

-- 2) lead_id required going forward
ALTER TABLE `tbl_loan_applications`
  MODIFY COLUMN `lead_id` VARCHAR(32) NOT NULL;

-- 3) Drop application_number (unique index uk_application_number drops with column)
ALTER TABLE `tbl_loan_applications`
  DROP COLUMN `application_number`;
