-- Portfolio health & repayment list performance (disbursed_at filter, repayment status+due_date)

SET @idx_la_disbursed_status = (
  SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE()
    AND table_name = 'tbl_loan_applications'
    AND index_name = 'idx_la_disbursed_status_at'
);
SET @sql_la = IF(
  @idx_la_disbursed_status = 0,
  'CREATE INDEX idx_la_disbursed_status_at ON tbl_loan_applications (application_status, disbursed_at)',
  'SELECT 1'
);
PREPARE stmt_la FROM @sql_la;
EXECUTE stmt_la;
DEALLOCATE PREPARE stmt_la;

SET @idx_rep_loan_status_due = (
  SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE()
    AND table_name = 'tbl_repayments'
    AND index_name = 'idx_rep_loan_status_due'
);
SET @sql_rep = IF(
  @idx_rep_loan_status_due = 0,
  'CREATE INDEX idx_rep_loan_status_due ON tbl_repayments (loan_application_id, status, due_date)',
  'SELECT 1'
);
PREPARE stmt_rep FROM @sql_rep;
EXECUTE stmt_rep;
DEALLOCATE PREPARE stmt_rep;
