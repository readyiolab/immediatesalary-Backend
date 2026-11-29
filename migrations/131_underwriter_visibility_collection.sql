-- Underwriter portfolio visibility: all journey + collection statuses (mostly view),
-- case/payment view perms, and admin.reports. Additive — does not wipe Role Management.
-- Note: subquery columns must NOT reuse can_update/can_create/can_edit names —
-- MySQL treats them as ambiguous against the target table in ON DUPLICATE KEY UPDATE.

-- Status ACL
INSERT INTO tbl_role_status_access (role_id, status_code, can_view, can_update)
SELECT r.id, s.status_code, 1, s.want_update
FROM tbl_roles r
CROSS JOIN (
  SELECT 'submitted' AS status_code, 0 AS want_update
  UNION ALL SELECT 'under_review', 0
  UNION ALL SELECT 'pending_eligibility', 0
  UNION ALL SELECT 'pending_pd', 0
  UNION ALL SELECT 'returned_to_credit_manager', 0
  UNION ALL SELECT 'recommended', 1
  UNION ALL SELECT 'approved', 1
  UNION ALL SELECT 'rejected', 1
  UNION ALL SELECT 'offer_sent', 1
  UNION ALL SELECT 'offer_accepted', 0
  UNION ALL SELECT 'video_declaration_pending', 0
  UNION ALL SELECT 'video_declaration_submitted', 0
  UNION ALL SELECT 'video_declaration_rejected', 0
  UNION ALL SELECT 'esign_pending', 0
  UNION ALL SELECT 'esign_completed', 0
  UNION ALL SELECT 'mandate_pending', 0
  UNION ALL SELECT 'payment_pending', 0
  UNION ALL SELECT 'disbursed', 0
  UNION ALL SELECT 'defaulted', 0
  UNION ALL SELECT 'closed', 0
  UNION ALL SELECT 'settled', 0
) s
WHERE r.role_code = 'underwriter'
ON DUPLICATE KEY UPDATE
  can_view = GREATEST(tbl_role_status_access.can_view, 1),
  can_update = GREATEST(tbl_role_status_access.can_update, VALUES(can_update));

-- Case / payment view + reports / unmask
INSERT INTO tbl_role_permissions
  (role_id, permission_code, can_view, can_create, can_edit, can_delete)
SELECT r.id, p.permission_code, 1, p.want_create, p.want_edit, 0
FROM tbl_roles r
CROSS JOIN (
  SELECT 'case.repayments' AS permission_code, 0 AS want_create, 0 AS want_edit
  UNION ALL SELECT 'case.disbursement', 0, 0
  UNION ALL SELECT 'case.loan_account', 0, 0
  UNION ALL SELECT 'payment.repayments', 0, 0
  UNION ALL SELECT 'payment.disbursal_sheet', 0, 0
  UNION ALL SELECT 'payment.video', 0, 0
  UNION ALL SELECT 'admin.reports', 0, 0
  UNION ALL SELECT 'system.unmask_pii', 0, 0
  UNION ALL SELECT 'leads.all', 1, 1
  UNION ALL SELECT 'leads.repeat', 1, 1
) p
WHERE r.role_code = 'underwriter'
ON DUPLICATE KEY UPDATE
  can_view = GREATEST(tbl_role_permissions.can_view, 1),
  can_create = GREATEST(tbl_role_permissions.can_create, VALUES(can_create)),
  can_edit = GREATEST(tbl_role_permissions.can_edit, VALUES(can_edit));
