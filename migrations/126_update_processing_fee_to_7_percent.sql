-- Migration: 126_update_processing_fee_to_7_percent.sql
-- Description: Update default Processing Fee from 6% to 7% so total product fees (7% + 2% + 0.5% + 0.5%) = 10%

UPDATE `tbl_fee_structures`
SET `default_value` = 7.0000
WHERE `fee_code` IN ('process_fee', 'processing_fee')
  AND `product_id` = 1;
