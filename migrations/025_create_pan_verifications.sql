CREATE TABLE IF NOT EXISTS `tbl_pan_verifications` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `user_id` int(10) unsigned NOT NULL,
  `pan_number` varchar(10) NOT NULL,
  `full_name` varchar(255) DEFAULT NULL,
  `dob` date DEFAULT NULL,
  `category` varchar(50) DEFAULT NULL,
  `status` varchar(20) DEFAULT 'invalid',
  `name_match` tinyint(1) DEFAULT 0,
  `dob_match` tinyint(1) DEFAULT 0,
  `aadhaar_seeding` varchar(20) DEFAULT 'na',
  `remarks` text DEFAULT NULL,
  `verification_response` JSON DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `fk_pan_user` (`user_id`),
  CONSTRAINT `fk_pan_user` FOREIGN KEY (`user_id`) REFERENCES `tbl_users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
