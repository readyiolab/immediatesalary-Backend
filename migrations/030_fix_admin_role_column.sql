-- Migration 030: Fix Admin Role Column
-- Changes tbl_admins.role from ENUM to VARCHAR to support dynamic roles

ALTER TABLE `tbl_admins` 
MODIFY COLUMN `role` VARCHAR(50) DEFAULT 'admin';

-- Add a comment for future reference
ALTER TABLE `tbl_admins` 
COMMENT = 'Updated role column to VARCHAR to support dynamic role management';
