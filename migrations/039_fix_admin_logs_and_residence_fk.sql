-- Migration: Fix Admin Activity Log Column Length
-- Date: 2026-04-18
-- Note: do not USE a hardcoded DB — migrate.js selects DB_NAME

-- Increase length of action_type to accommodate long URLs with query params
ALTER TABLE `tbl_admin_activity_logs` 
MODIFY COLUMN `action_type` VARCHAR(500) NOT NULL;
