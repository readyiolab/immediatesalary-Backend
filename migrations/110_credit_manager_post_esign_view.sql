-- Credit managers keep assigned apps visible through e-sign / mandate / payout wait (until disbursed).
-- View-only on post-esign statuses — ops remains the writer for disbursement.
INSERT INTO tbl_role_status_access (role_id, status_code, can_view, can_update)
SELECT r.id, s.status_code, 1, 0
FROM tbl_roles r
CROSS JOIN (
  SELECT 'approved' AS status_code UNION ALL
  SELECT 'offer_accepted' UNION ALL
  SELECT 'video_declaration_rejected' UNION ALL
  SELECT 'esign_pending' UNION ALL
  SELECT 'esign_completed' UNION ALL
  SELECT 'mandate_pending' UNION ALL
  SELECT 'payment_pending'
) s
WHERE r.role_code = 'credit_manager'
ON DUPLICATE KEY UPDATE can_view = GREATEST(can_view, 1);
