-- Credit managers keep their assigned cases visible through the full pipeline until disbursed.
-- View-only after Recommended; fills the gaps left by 110 (offer_sent, video pending/submitted, disbursed).
-- Additive — does not wipe Role Management customizations or existing update rights.
INSERT INTO tbl_role_status_access (role_id, status_code, can_view, can_update)
SELECT r.id, s.status_code, 1, 0
FROM tbl_roles r
CROSS JOIN (
  SELECT 'approved' AS status_code UNION ALL
  SELECT 'offer_sent' UNION ALL
  SELECT 'offer_accepted' UNION ALL
  SELECT 'video_declaration_pending' UNION ALL
  SELECT 'video_declaration_submitted' UNION ALL
  SELECT 'video_declaration_rejected' UNION ALL
  SELECT 'esign_pending' UNION ALL
  SELECT 'esign_completed' UNION ALL
  SELECT 'mandate_pending' UNION ALL
  SELECT 'payment_pending' UNION ALL
  SELECT 'disbursed'
) s
WHERE r.role_code = 'credit_manager'
ON DUPLICATE KEY UPDATE can_view = GREATEST(can_view, 1);
