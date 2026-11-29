-- Migration: Reconcile Refresh Tokens Table
-- Description: Ensures tbl_refresh_tokens supports both users and admins by adding admin_id and making user_id optional.

-- 1. Make user_id nullable (tokens can now belong to either user OR admin)
ALTER TABLE `tbl_refresh_tokens` MODIFY `user_id` INT(10) UNSIGNED NULL;

-- 2. Add admin_id column if it doesn't exist
ALTER TABLE `tbl_refresh_tokens` ADD COLUMN `admin_id` INT(10) UNSIGNED NULL AFTER `user_id`;

-- 3. Add foreign key for admin_id
-- We use a name that matches previous patterns to avoid duplicates if possible, 
-- but since we are 'reconciling', we'll name it explicitly.
ALTER TABLE `tbl_refresh_tokens` 
ADD CONSTRAINT `fk_refresh_admin_v2` FOREIGN KEY IF NOT EXISTS (`admin_id`) REFERENCES `tbl_admins` (`id`) ON DELETE CASCADE;

-- 4. Add index for admin_id and token for fast lookup during refresh
CREATE INDEX IF NOT EXISTS `idx_admin_token_v2` ON `tbl_refresh_tokens` (`admin_id`, `token`(100));
