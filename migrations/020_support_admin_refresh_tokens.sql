-- Migration: Support Admin Refresh Tokens
-- Description: Add admin_id to tbl_refresh_tokens and make user_id nullable to support cross-role session persistence.

-- 1. Make user_id nullable since a token will belong to EITHER a user OR an admin
ALTER TABLE `tbl_refresh_tokens` MODIFY `user_id` int(10) unsigned DEFAULT NULL;

-- 2. Add admin_id column
ALTER TABLE `tbl_refresh_tokens` ADD COLUMN `admin_id` int(10) unsigned DEFAULT NULL AFTER `user_id`;

-- 3. Add index for admin_id and token for fast lookup during refresh
ALTER TABLE `tbl_refresh_tokens` ADD KEY `idx_admin_token` (`admin_id`, `token`(100));

-- 4. Add foreign key constraint for admin_id
ALTER TABLE `tbl_refresh_tokens` 
ADD CONSTRAINT `fk_refresh_admin` FOREIGN KEY (`admin_id`) REFERENCES `tbl_admins` (`id`) ON DELETE CASCADE;
