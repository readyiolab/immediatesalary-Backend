-- Migration: 129_single_10pct_platform_fee.sql
-- Description: Single active fee — process_fee at 10% (Platform Fee / PF).
-- Deactivate platform_fee, verification_charges, convenience_charges, and legacy aliases.

UPDATE `tbl_fee_structures`
SET
  `default_value` = 10.0000,
  `max_value` = GREATEST(COALESCE(`max_value`, 0), 10.0000),
  `fee_name` = 'Platform Fee',
  `is_active` = 1,
  `display_order` = 1
WHERE `fee_code` = 'process_fee';

UPDATE `tbl_fee_structures`
SET `is_active` = 0
WHERE `fee_code` IN (
  'platform_fee',
  'verification_charges',
  'convenience_charges',
  'processing_fee',
  'other_charges'
);
