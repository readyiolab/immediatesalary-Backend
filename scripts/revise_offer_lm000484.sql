-- =============================================================================
-- SAFE OFFER REVISION FOR LEAD LM000484 (Satyendra Fulchand Yadav)
-- Customer: CUS000431 | Lead: LM000484 | Current Status: Video Submitted
-- =============================================================================

-- STEP 1: Verify current state
SELECT 
  la.id AS application_id,
  la.lead_id,
  la.loan_account_number,
  la.application_status,
  la.customer_status,
  la.approved_amount,
  la.tenure_days,
  la.video_declaration_url,
  vd.id AS video_id,
  vd.status AS video_status
FROM tbl_loan_applications la
LEFT JOIN tbl_video_declarations vd ON vd.loan_application_id = la.id
WHERE la.lead_id = 'LM000484';

-- STEP 2: Safe Reset back to offer revision
START TRANSACTION;

SET @lead_id = 'LM000484';
SET @app_id = (SELECT id FROM tbl_loan_applications WHERE lead_id = @lead_id LIMIT 1);

-- Invalidate previous video declaration
UPDATE tbl_video_declarations 
SET 
  status = 'rejected',
  rejection_comment = 'Offer terms revised (tenure update). Customer must re-record video declaration after accepting updated offer.'
WHERE loan_application_id = @app_id;

-- Reset application status back to offer_sent (or approved)
UPDATE tbl_loan_applications
SET 
  application_status = 'offer_sent',
  customer_status = 'pending_offer',
  internal_status = 'offer_sent',
  video_declaration_url = NULL,
  video_verified_at = NULL,
  offer_accepted_at = NULL,
  admin_remarks = 'Video rejected for offer tenure update'
WHERE id = @app_id;

-- STEP 3: Verify updated state
SELECT 
  id, lead_id, application_status, customer_status, tenure_days, video_declaration_url
FROM tbl_loan_applications
WHERE id = @app_id;

-- When ready, run COMMIT; (or ROLLBACK to test)
-- COMMIT;
ROLLBACK;
