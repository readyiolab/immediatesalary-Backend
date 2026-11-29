-- Credit Manager: view-only access to draft applications (+ auto credit_assigned_to via code).
-- Additive — does not wipe Role Management customizations.
-- REQUIRED on each environment for CMs to see drafts in list filters.
-- Mirrors underwriter draft visibility from 134_underwriter_disburse_draft.sql.

INSERT INTO tbl_role_status_access (role_id, status_code, can_view, can_update)
SELECT r.id, 'draft', 1, 0
FROM tbl_roles r
WHERE r.role_code = 'credit_manager'
ON DUPLICATE KEY UPDATE
  can_view = GREATEST(can_view, 1),
  can_update = 0;
