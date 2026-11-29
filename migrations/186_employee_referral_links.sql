-- 186: Employee / individual referral UTM link registry (separate from CM share)

CREATE TABLE IF NOT EXISTS `tbl_employee_referral_links` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `display_name` VARCHAR(120) NOT NULL,
  `campaign_slug` VARCHAR(80) NOT NULL,
  `created_by_admin_id` INT UNSIGNED DEFAULT NULL,
  `status` ENUM('active', 'inactive') NOT NULL DEFAULT 'active',
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_employee_referral_campaign_slug` (`campaign_slug`),
  KEY `idx_employee_referral_status` (`status`),
  KEY `idx_employee_referral_created_by` (`created_by_admin_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
