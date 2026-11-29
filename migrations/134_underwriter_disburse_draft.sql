-- Underwriter / Approver: punch disbursal + view draft applications.
-- Additive — does not wipe Role Management customizations.

-- Draft visibility
INSERT INTO tbl_role_status_access (role_id, status_code, can_view, can_update)
SELECT r.id, 'draft', 1, 0
FROM tbl_roles r
WHERE r.role_code = 'underwriter'
ON DUPLICATE KEY UPDATE
  can_view = GREATEST(tbl_role_status_access.can_view, 1),
  can_update = GREATEST(tbl_role_status_access.can_update, VALUES(can_update));

-- Disbursal punch edit on sheet + case Pay out tab
INSERT INTO tbl_role_permissions
  (role_id, permission_code, can_view, can_create, can_edit, can_delete)
SELECT r.id, p.permission_code, 1, 0, 1, 0
FROM tbl_roles r
CROSS JOIN (
  SELECT 'payment.disbursal_sheet' AS permission_code
  UNION ALL SELECT 'case.disbursement'
) p
WHERE r.role_code = 'underwriter'
ON DUPLICATE KEY UPDATE
  can_view = GREATEST(tbl_role_permissions.can_view, 1),
  can_edit = GREATEST(tbl_role_permissions.can_edit, 1);
