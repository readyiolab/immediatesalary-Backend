-- Video verify used to update the oldest tbl_video_declarations row, while the disbursal sheet
-- requires the newest row to be verified. Mark the newest row verified only when it is still
-- submitted, an older row was verified after it was uploaded, and the loan is past video review.
-- Touches no other rows; safe to re-run.
UPDATE tbl_video_declarations vd
JOIN (
  SELECT loan_application_id, MAX(id) AS max_id
  FROM tbl_video_declarations
  GROUP BY loan_application_id
) latest ON latest.max_id = vd.id
JOIN tbl_loan_applications la ON la.id = vd.loan_application_id
JOIN tbl_video_declarations prev
  ON prev.loan_application_id = vd.loan_application_id
 AND prev.id < vd.id
 AND prev.status = 'verified'
 AND prev.reviewed_at >= vd.uploaded_at
SET vd.status = 'verified',
    vd.reviewed_by = prev.reviewed_by,
    vd.reviewed_at = prev.reviewed_at
WHERE vd.status = 'submitted'
  AND la.application_status IN ('esign_pending','esign_completed','mandate_pending','payment_pending','disbursed');
