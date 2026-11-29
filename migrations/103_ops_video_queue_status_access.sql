-- Operations Manager verifies video declarations. Queue must include video statuses
-- (assignment previously started only at esign_pending, so ops saw 0 applications).
INSERT INTO tbl_role_status_access (role_id, status_code, can_view, can_update)
SELECT r.id, s.status_code, 1, 1
FROM tbl_roles r
CROSS JOIN (
  SELECT 'video_declaration_pending' AS status_code
  UNION ALL SELECT 'video_declaration_submitted'
  UNION ALL SELECT 'video_declaration_rejected'
  UNION ALL SELECT 'offer_accepted'
) s
WHERE r.role_code IN ('operations_manager', 'operations')
ON DUPLICATE KEY UPDATE can_view = 1, can_update = 1;
