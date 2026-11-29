-- Ops portfolio visibility: offer_sent / approved / rejected / defaulted (view)
-- plus CM-like case view permissions. Additive — does not wipe custom Role Management.

-- Status ACL (view-only where Ops should not write)
-- Note: subquery column must NOT be named can_update — MySQL treats it as ambiguous
-- against tbl_role_status_access.can_update in ON DUPLICATE KEY UPDATE.
INSERT INTO tbl_role_status_access (role_id, status_code, can_view, can_update)
SELECT r.id, s.status_code, 1, s.want_update
FROM tbl_roles r
CROSS JOIN (
  SELECT 'approved' AS status_code, 0 AS want_update
  UNION ALL SELECT 'offer_sent', 0
  UNION ALL SELECT 'rejected', 0
  UNION ALL SELECT 'defaulted', 0
) s
WHERE r.role_code IN ('operations_manager', 'operations')
ON DUPLICATE KEY UPDATE
  can_view = GREATEST(tbl_role_status_access.can_view, 1),
  can_update = GREATEST(tbl_role_status_access.can_update, VALUES(can_update));

-- Ensure offer_accepted remains visible/writable for Ops video handoff
INSERT INTO tbl_role_status_access (role_id, status_code, can_view, can_update)
SELECT r.id, 'offer_accepted', 1, 1
FROM tbl_roles r
WHERE r.role_code IN ('operations_manager', 'operations')
ON DUPLICATE KEY UPDATE
  can_view = GREATEST(tbl_role_status_access.can_view, 1),
  can_update = GREATEST(tbl_role_status_access.can_update, 1);

-- Case evidence tabs (view-only — recommend/CAM writes stay blocked in app code)
INSERT INTO tbl_role_permissions
  (role_id, permission_code, can_view, can_create, can_edit, can_delete)
SELECT r.id, p.permission_code, 1, 0, 0, 0
FROM tbl_roles r
CROSS JOIN (
  SELECT 'case.digio_kyc' AS permission_code
  UNION ALL SELECT 'case.verification'
  UNION ALL SELECT 'case.bre'
  UNION ALL SELECT 'case.actions'
) p
WHERE r.role_code IN ('operations_manager', 'operations')
ON DUPLICATE KEY UPDATE can_view = GREATEST(tbl_role_permissions.can_view, 1);
