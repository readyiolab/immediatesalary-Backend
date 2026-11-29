-- Role menu parity: status access for operations_manager and collection_manager
-- Run: npm run migrate

-- Ensure roles exist (IDs assigned by auto_increment)
INSERT INTO `tbl_roles` (`role_code`, `role_name`, `description`, `is_active`)
SELECT 'operations_manager', 'Operations Manager', 'E-Sign, mandate, disbursement oversight', 1
FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM `tbl_roles` WHERE `role_code` = 'operations_manager');

INSERT INTO `tbl_roles` (`role_code`, `role_name`, `description`, `is_active`)
SELECT 'collection_manager', 'Collection Manager', 'Collections, recovery, and settlements', 1
FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM `tbl_roles` WHERE `role_code` = 'collection_manager');

-- operations_manager: same pipeline visibility as operations (role_id 5)
INSERT INTO `tbl_role_status_access` (`role_id`, `status_code`, `can_view`, `can_update`)
SELECT om.id, rsa.status_code, rsa.can_view, rsa.can_update
FROM `tbl_roles` om
INNER JOIN `tbl_roles` ops ON ops.role_code = 'operations'
INNER JOIN `tbl_role_status_access` rsa ON rsa.role_id = ops.id
WHERE om.role_code = 'operations_manager'
ON DUPLICATE KEY UPDATE
  `can_view` = VALUES(`can_view`),
  `can_update` = VALUES(`can_update`);

-- collection_manager: post-disbursement portfolio
INSERT INTO `tbl_role_status_access` (`role_id`, `status_code`, `can_view`, `can_update`)
SELECT cm.id, v.status_code, v.can_view, v.can_update
FROM `tbl_roles` cm
CROSS JOIN (
  SELECT 'disbursed' AS status_code, 1 AS can_view, 1 AS can_update UNION ALL
  SELECT 'defaulted', 1, 1 UNION ALL
  SELECT 'closed', 1, 0 UNION ALL
  SELECT 'settled', 1, 0 UNION ALL
  SELECT 'rejected', 1, 0 UNION ALL
  SELECT 'offer_rejected', 1, 0
) v
WHERE cm.role_code = 'collection_manager'
ON DUPLICATE KEY UPDATE
  `can_view` = VALUES(`can_view`),
  `can_update` = VALUES(`can_update`);
