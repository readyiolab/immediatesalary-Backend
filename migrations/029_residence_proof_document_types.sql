-- Migration 029: Add missing document_type ENUM values for tbl_residence_proofs
-- The frontend sends 'aadhaar_front', 'aadhaar_back', 'pan_front' but the
-- database ENUM only had 'aadhaar_card' and 'pan_card'. This causes:
--   Error: Data truncated for column 'document_type' at row 1

ALTER TABLE `tbl_residence_proofs` 
MODIFY COLUMN `document_type` ENUM(
  'electricity_bill',
  'gas_bill',
  'water_bill',
  'telephone_bill',
  'rent_agreement',
  'property_tax',
  'bank_statement',
  'passport',
  'voter_id',
  'driving_license',
  'aadhaar_card',
  'aadhaar_front',
  'aadhaar_back',
  'pan_card',
  'pan_front',
  'utility_bill',
  'other'
) NOT NULL;
