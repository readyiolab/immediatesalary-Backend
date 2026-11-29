-- Migration 055: Admin application detail view — per-app document lookups

ALTER TABLE tbl_residence_proofs
  ADD INDEX idx_rp_loan_app_created (loan_application_id, created_at);

ALTER TABLE tbl_bank_statements
  ADD INDEX idx_bs_loan_app_created (loan_application_id, created_at);

ALTER TABLE tbl_salary_slips
  ADD INDEX idx_ss_loan_app_created (loan_application_id, created_at);

ALTER TABLE tbl_esign_documents
  ADD INDEX idx_esign_loan_app_created (loan_application_id, created_at);

ALTER TABLE tbl_bre_evaluations
  ADD INDEX idx_bre_app_evaluated (loan_application_id, evaluated_at);

ALTER TABLE tbl_loan_applications
  ADD INDEX idx_la_user_status_created (user_id, application_status, created_at);

ALTER TABLE tbl_disbursal_bank_details
  ADD INDEX idx_dbd_user_primary (user_id, is_primary);
