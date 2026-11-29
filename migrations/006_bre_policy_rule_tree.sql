ALTER TABLE `tbl_bre_policies`
ADD COLUMN `rule_tree` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL AFTER `rule_type`;
