-- 180: Stable short share codes for Credit Manager customer links

ALTER TABLE `tbl_admins`
  ADD COLUMN `share_code` VARCHAR(12) DEFAULT NULL AFTER `status`;

CREATE UNIQUE INDEX `uk_admins_share_code` ON `tbl_admins` (`share_code`);
