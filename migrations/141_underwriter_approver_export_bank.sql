-- Grant underwriter and approver roles permission for disbursal sheet export and payout actions
INSERT INTO tbl_role_permissions
  (role_id, permission_code, can_view, can_create, can_edit, can_delete)
SELECT r.id, p.permission_code, 1, 1, 1, 0
FROM tbl_roles r
CROSS JOIN (
  SELECT 'payment.disbursal_sheet' AS permission_code
  UNION ALL SELECT 'case.disbursement'
  UNION ALL SELECT 'payment.payout'
) p
WHERE r.role_code IN ('underwriter', 'approver')
ON DUPLICATE KEY UPDATE
  can_view = 1,
  can_create = 1,
  can_edit = 1;
