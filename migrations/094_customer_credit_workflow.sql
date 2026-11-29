-- Customer ID / Lead ID / Loan Acc ID family, credit-manager assignment, reference verification

ALTER TABLE `tbl_users`
  ADD COLUMN `customer_code` VARCHAR(16) DEFAULT NULL AFTER `uuid`,
  ADD COLUMN `aadhaar_hash` CHAR(64) DEFAULT NULL AFTER `customer_code`,
  ADD COLUMN `reference_verification_status` ENUM('pending','verified','failed') NOT NULL DEFAULT 'pending' AFTER `aadhaar_hash`;

ALTER TABLE `tbl_loan_applications`
  ADD COLUMN `lead_seq` INT UNSIGNED DEFAULT NULL AFTER `application_number`,
  ADD COLUMN `lead_id` VARCHAR(32) DEFAULT NULL AFTER `lead_seq`,
  ADD COLUMN `loan_account_number` VARCHAR(32) DEFAULT NULL AFTER `lead_id`,
  ADD COLUMN `credit_assigned_to` INT UNSIGNED DEFAULT NULL AFTER `assigned_at`,
  ADD COLUMN `credit_assigned_at` DATETIME DEFAULT NULL AFTER `credit_assigned_to`;

ALTER TABLE `tbl_reference_details`
  ADD COLUMN `verified_by` INT UNSIGNED DEFAULT NULL AFTER `verified_at`,
  ADD COLUMN `verification_call_id` INT UNSIGNED DEFAULT NULL AFTER `verified_by`;

ALTER TABLE `tbl_call_logs`
  ADD COLUMN `reference_id` INT UNSIGNED DEFAULT NULL AFTER `application_id`;

UPDATE `tbl_users` u
INNER JOIN (
  SELECT id, CONCAT('CUS', LPAD(ROW_NUMBER() OVER (ORDER BY id), 6, '0')) AS gen_code
  FROM `tbl_users`
) numbered ON numbered.id = u.id
SET u.customer_code = numbered.gen_code
WHERE u.customer_code IS NULL OR u.customer_code = '';

UPDATE `tbl_loan_applications` la
INNER JOIN (
  SELECT
    id,
    ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY created_at ASC, id ASC) AS seq
  FROM `tbl_loan_applications`
) numbered ON numbered.id = la.id
INNER JOIN `tbl_users` u ON u.id = la.user_id
SET
  la.lead_seq = numbered.seq,
  la.lead_id = CONCAT(u.customer_code, '-LM', LPAD(numbered.seq, 2, '0'))
WHERE la.lead_id IS NULL OR la.lead_id = '';

UPDATE `tbl_loan_applications` la
INNER JOIN `tbl_users` u ON u.id = la.user_id
SET la.loan_account_number = CONCAT(u.customer_code, '-LA', LPAD(la.lead_seq, 2, '0'))
WHERE la.application_status IN ('disbursed', 'closed', 'defaulted', 'settled')
  AND la.lead_seq IS NOT NULL
  AND (la.loan_account_number IS NULL OR la.loan_account_number = '');

CREATE UNIQUE INDEX `uk_users_customer_code` ON `tbl_users` (`customer_code`);
CREATE UNIQUE INDEX `uk_users_aadhaar_hash` ON `tbl_users` (`aadhaar_hash`);
CREATE UNIQUE INDEX `uk_loan_lead_id` ON `tbl_loan_applications` (`lead_id`);
CREATE UNIQUE INDEX `uk_loan_account_number` ON `tbl_loan_applications` (`loan_account_number`);
CREATE INDEX `idx_loan_credit_assigned` ON `tbl_loan_applications` (`credit_assigned_to`, `application_status`);
CREATE INDEX `idx_loan_lead_seq_user` ON `tbl_loan_applications` (`user_id`, `lead_seq`);
CREATE INDEX `idx_call_logs_reference` ON `tbl_call_logs` (`reference_id`);
CREATE INDEX `idx_users_city_lookup` ON `tbl_user_profiles` (`city`);
