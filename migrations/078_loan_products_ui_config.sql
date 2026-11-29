-- Additive: product UI section config for Loan Account view (nullable = existing products unchanged)
ALTER TABLE tbl_loan_products
  ADD COLUMN ui_config JSON NULL COMMENT 'Optional UI flags e.g. loanAccountView sections/fields'
  AFTER auto_debit_type;
