-- 179: Credit Manager UTM attribution on customer signup (first-touch)

ALTER TABLE `tbl_users`
  ADD COLUMN `utm_source` VARCHAR(64) DEFAULT NULL AFTER `referred_by_code`,
  ADD COLUMN `utm_medium` VARCHAR(64) DEFAULT NULL AFTER `utm_source`,
  ADD COLUMN `utm_campaign` VARCHAR(128) DEFAULT NULL AFTER `utm_medium`,
  ADD COLUMN `utm_content` VARCHAR(128) DEFAULT NULL AFTER `utm_campaign`,
  ADD COLUMN `acquired_by_admin_id` INT UNSIGNED DEFAULT NULL AFTER `utm_content`,
  ADD COLUMN `utm_captured_at` DATETIME DEFAULT NULL AFTER `acquired_by_admin_id`;

CREATE INDEX `idx_users_acquired_by_admin` ON `tbl_users` (`acquired_by_admin_id`);
CREATE INDEX `idx_users_utm_source` ON `tbl_users` (`utm_source`);
