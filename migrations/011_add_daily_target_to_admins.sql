-- Migration: Add daily_target to tbl_admins
-- This column is required for telecaller dashboard stats.

ALTER TABLE `tbl_admins` 
ADD COLUMN `daily_target` int(11) DEFAULT 50 AFTER `role_id`;
