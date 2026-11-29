-- Underwriter / Approver: view access for Payment → Payout review (payment.payout).
-- Additive — does not wipe Role Management customizations.

INSERT INTO tbl_role_permissions
  (role_id, permission_code, can_view, can_create, can_edit, can_delete)
SELECT r.id, 'payment.payout', 1, 0, 0, 0
FROM tbl_roles r
WHERE r.role_code = 'underwriter'
ON DUPLICATE KEY UPDATE
  can_view = GREATEST(tbl_role_permissions.can_view, 1);
