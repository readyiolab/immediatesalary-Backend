-- Telecaller: view-only access to disbursed applications (Disbursed chip + document downloads).
-- Additive — does not wipe Role Management customizations.
-- REQUIRED on each environment for telecallers to see disbursed loans in list filters.

INSERT INTO tbl_role_status_access (role_id, status_code, can_view, can_update)
SELECT r.id, 'disbursed', 1, 0
FROM tbl_roles r
WHERE r.role_code = 'telecaller'
ON DUPLICATE KEY UPDATE
  can_view = GREATEST(can_view, 1),
  can_update = 0;
