-- Migration 092: Normalize Operations naming + track workflow preset seed
-- Module permissions are applied by scripts/seed_role_presets.js (hooked from migrate.js)

UPDATE `tbl_roles`
SET `role_name` = 'Operations (legacy)',
    `description` = 'Legacy role — use Operations Manager for new staff. Existing accounts keep working.'
WHERE `role_code` = 'operations';

UPDATE `tbl_roles`
SET `role_name` = 'Operations Manager',
    `description` = 'After customer accepts — verify video, track e-sign & mandate, then disburse.'
WHERE `role_code` = 'operations_manager';

UPDATE `tbl_roles`
SET `description` = 'Verify KYC, documents, and BRE — then recommend or reject. Cannot approve or disburse.'
WHERE `role_code` = 'credit_manager';

UPDATE `tbl_roles`
SET `description` = 'Receives recommended cases — approve, reject, or send offer with product terms.'
WHERE `role_code` = 'underwriter';

INSERT INTO `tbl_roles` (`role_code`, `role_name`, `description`, `is_active`)
SELECT 'operations_manager', 'Operations Manager', 'After customer accepts — verify video, track e-sign & mandate, then disburse.', 1
FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM `tbl_roles` WHERE `role_code` = 'operations_manager');

INSERT INTO `tbl_roles` (`role_code`, `role_name`, `description`, `is_active`)
SELECT 'collection_manager', 'Collection Manager', 'Post-disbursement collections and repayment follow-up.', 1
FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM `tbl_roles` WHERE `role_code` = 'collection_manager');
