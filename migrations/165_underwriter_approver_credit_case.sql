-- Underwriter and Approver can work the credit case (CAM, fresh, drafts, under review).
-- Underwriter rows are also replaced by the role preset seed; this keeps Approver in step.

INSERT INTO tbl_role_permissions
  (role_id, permission_code, can_view, can_create, can_edit, can_delete)
SELECT r.id, p.permission_code, 1, 1, 1, 0
FROM tbl_roles r
CROSS JOIN (
  SELECT 'leads.fresh' AS permission_code
  UNION ALL SELECT 'leads.drafts'
  UNION ALL SELECT 'sanction.under_review'
  UNION ALL SELECT 'sanction.recommended'
  UNION ALL SELECT 'sanction.rejected'
) p
WHERE r.role_code IN ('underwriter', 'approver')
ON DUPLICATE KEY UPDATE
  can_view = 1,
  can_create = 1,
  can_edit = 1;

INSERT INTO tbl_role_status_access (role_id, status_code, can_view, can_update)
SELECT r.id, s.status_code, 1, 1
FROM tbl_roles r
CROSS JOIN (
  SELECT 'draft' AS status_code
  UNION ALL SELECT 'submitted'
  UNION ALL SELECT 'under_review'
  UNION ALL SELECT 'pending_eligibility'
  UNION ALL SELECT 'pending_pd'
  UNION ALL SELECT 'returned_to_credit_manager'
  UNION ALL SELECT 'recommended'
) s
WHERE r.role_code IN ('underwriter', 'approver')
ON DUPLICATE KEY UPDATE can_view = 1, can_update = 1;
