-- 187: Deduped click events for employee referral UTM short links

CREATE TABLE IF NOT EXISTS `tbl_employee_referral_clicks` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `referral_link_id` INT UNSIGNED NOT NULL,
  `campaign_slug` VARCHAR(80) NOT NULL,
  `session_key` VARCHAR(64) NOT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_referral_click_session` (`campaign_slug`, `session_key`),
  KEY `idx_referral_click_link` (`referral_link_id`),
  KEY `idx_referral_click_created` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
