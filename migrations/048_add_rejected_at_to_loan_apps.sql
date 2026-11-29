-- Add rejected_at column to tbl_loan_applications
ALTER TABLE tbl_loan_applications 
ADD COLUMN rejected_at DATETIME NULL AFTER application_status;

-- Populate rejected_at for existing rejected loans where possible
UPDATE tbl_loan_applications 
SET rejected_at = updated_at 
WHERE (application_status = 'rejected' OR application_status = 'offer_rejected') AND rejected_at IS NULL;
