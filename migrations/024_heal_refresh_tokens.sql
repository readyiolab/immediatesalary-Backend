-- Migration: Heal Refresh Tokens Table for Admin Support
-- Description: Makes user_id nullable and adds admin_id to support separate authentication tokens.

ALTER TABLE `tbl_refresh_tokens` MODIFY `user_id` INT(10) UNSIGNED NULL;
ALTER TABLE `tbl_refresh_tokens` ADD COLUMN `admin_id` INT(10) UNSIGNED NULL AFTER `user_id`;
CREATE INDEX IF NOT EXISTS `idx_admin_id` ON `tbl_refresh_tokens` (`admin_id`);
CREATE INDEX IF NOT EXISTS `idx_user_id` ON `tbl_refresh_tokens` (`user_id`);
