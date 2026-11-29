-- Migration 093: Only Operations Manager is assignable for ops work
-- Legacy role_code `operations` is deactivated (existing admins keep working via role_code gates)

UPDATE `tbl_roles`
SET `role_name` = 'Operations Manager',
    `description` = 'After customer accepts — verify video, track e-sign & mandate, then disburse.',
    `is_active` = 1
WHERE `role_code` = 'operations_manager';

UPDATE `tbl_roles`
SET `role_name` = 'Operations (legacy)',
    `description` = 'Legacy role — use Operations Manager for new staff. Existing accounts keep working.',
    `is_active` = 0
WHERE `role_code` = 'operations';

INSERT INTO `tbl_roles` (`role_code`, `role_name`, `description`, `is_active`)
SELECT 'operations_manager', 'Operations Manager',
       'After customer accepts — verify video, track e-sign & mandate, then disburse.', 1
FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM `tbl_roles` WHERE `role_code` = 'operations_manager');
