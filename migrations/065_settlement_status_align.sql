-- Align settlement request status with application code (settlement_paid = completed in UI)
-- Safe to re-run: MODIFY is idempotent if enum already matches.

ALTER TABLE `tbl_settlement_requests`
  MODIFY COLUMN `status` ENUM(
    'pending_approval',
    'approved',
    'rejected',
    'settlement_paid',
    'failed',
    'completed'
  ) NOT NULL DEFAULT 'pending_approval';

-- Legacy rows (if any were stored as completed before enum fix)
UPDATE `tbl_settlement_requests`
SET `status` = 'settlement_paid'
WHERE `status` = 'completed';
