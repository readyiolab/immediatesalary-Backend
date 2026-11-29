-- Secure, time-limited customer video declaration upload links
CREATE TABLE IF NOT EXISTS `tbl_video_declaration_tokens` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `loan_application_id` INT NOT NULL,
  `user_id` INT NOT NULL,
  `token` VARCHAR(64) NOT NULL,
  `status` ENUM('pending', 'used', 'expired', 'revoked') NOT NULL DEFAULT 'pending',
  `expires_at` DATETIME NOT NULL,
  `used_at` DATETIME NULL,
  `video_url` TEXT NULL,
  `created_by_admin` INT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NULL ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `idx_vdt_token` (`token`),
  KEY `idx_vdt_app` (`loan_application_id`),
  KEY `idx_vdt_user` (`user_id`),
  KEY `idx_vdt_status_exp` (`status`, `expires_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
