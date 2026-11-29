-- Disbursal sheet list / queue performance indexes

ALTER TABLE `tbl_disbursements`
  ADD INDEX `idx_disb_sheet_batch_app` (`sheet_status`, `batch_id`, `loan_application_id`);

ALTER TABLE `tbl_loan_applications`
  ADD INDEX `idx_la_status_mandate_ops` (`application_status`, `mandate_status`, `ops_assigned_to`);
