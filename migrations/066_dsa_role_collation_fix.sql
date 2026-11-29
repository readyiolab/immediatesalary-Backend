-- Align admin role column collations (prevents ER_CANT_AGGREGATE_NCOLLATIONS on DSA queries)
-- Safe to re-run: skips if already utf8mb4_unicode_ci

ALTER TABLE `tbl_admins`
  MODIFY COLUMN `role` VARCHAR(50) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL;

ALTER TABLE `tbl_roles`
  MODIFY COLUMN `role_code` VARCHAR(50) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL;
