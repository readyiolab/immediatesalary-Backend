ALTER TABLE `tbl_loan_applications`
  ADD COLUMN `payout_hold` TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN `payout_hold_reason` VARCHAR(500) DEFAULT NULL,
  ADD COLUMN `payout_held_by` INT(10) UNSIGNED DEFAULT NULL,
  ADD COLUMN `payout_held_at` DATETIME DEFAULT NULL,
  ADD COLUMN `payout_hold_released_by` INT(10) UNSIGNED DEFAULT NULL,
  ADD COLUMN `payout_hold_released_at` DATETIME DEFAULT NULL;
