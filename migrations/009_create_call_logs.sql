-- Migration: Create tbl_call_logs
-- This table was missing from the database.

DROP TABLE IF EXISTS `tbl_call_logs`;
CREATE TABLE `tbl_call_logs` (
  `id` int UNSIGNED NOT NULL AUTO_INCREMENT,
  `admin_id` int UNSIGNED NOT NULL,
  `user_id` int UNSIGNED NOT NULL,
  `application_id` int UNSIGNED DEFAULT NULL,
  `call_status` varchar(50) COLLATE utf8mb4_unicode_ci NOT NULL,
  `remarks` text COLLATE utf8mb4_unicode_ci,
  `created_at` datetime DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_admin_id` (`admin_id`),
  KEY `idx_user_id` (`user_id`),
  KEY `idx_app_id` (`application_id`),
  CONSTRAINT `fk_call_admin` FOREIGN KEY (`admin_id`) REFERENCES `tbl_admins` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_call_user` FOREIGN KEY (`user_id`) REFERENCES `tbl_users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_call_loan` FOREIGN KEY (`application_id`) REFERENCES `tbl_loan_applications` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
