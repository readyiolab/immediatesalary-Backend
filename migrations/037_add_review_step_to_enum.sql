-- Migration 037: Add 'review' to tbl_application_steps step_name ENUM
-- Fix: The application code uses 'review' as a step name but the DB ENUM didn't include it,
-- causing "Data truncated for column 'step_name'" errors on loan submission.

ALTER TABLE `tbl_application_steps`
  MODIFY COLUMN `step_name` ENUM(
    'eligibility',
    'ekyc',
    'selfie',
    'bank_statement',
    'loan_offer',
    'residence_proof',
    'reference',
    'disbursal_bank',
    'review',
    'esign'
  ) NOT NULL;
