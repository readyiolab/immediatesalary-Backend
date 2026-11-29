-- Credit managers must see applications returned from underwriter
INSERT INTO tbl_role_status_access (role_id, status_code, can_view, can_update)
SELECT id, 'returned_to_credit_manager', 1, 1
FROM tbl_roles
WHERE role_code = 'credit_manager'
ON DUPLICATE KEY UPDATE can_view = 1, can_update = 1;
