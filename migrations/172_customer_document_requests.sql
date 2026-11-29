-- 172_customer_document_requests.sql
-- Table definitions for Customer Document Collection via WhatsApp / Web Link

CREATE TABLE IF NOT EXISTS `tbl_document_requests` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `user_id` INT NOT NULL,
  `loan_application_id` INT NOT NULL,
  `request_token` VARCHAR(64) NOT NULL,
  `status` ENUM('pending', 'partially_submitted', 'submitted', 'under_review', 'approved', 'rejected') NOT NULL DEFAULT 'pending',
  `customer_notes` TEXT NULL,
  `admin_notes` TEXT NULL,
  `requested_by_admin_id` INT NULL,
  `expires_at` DATETIME NOT NULL,
  `submitted_at` DATETIME NULL,
  `reviewed_by_admin_id` INT NULL,
  `reviewed_at` DATETIME NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NULL ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `idx_doc_req_token` (`request_token`),
  KEY `idx_doc_req_app` (`loan_application_id`),
  KEY `idx_doc_req_user` (`user_id`),
  KEY `idx_doc_req_status` (`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `tbl_document_request_items` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `document_request_id` INT NOT NULL,
  `document_type` VARCHAR(64) NOT NULL,
  `document_title` VARCHAR(255) NOT NULL,
  `description` VARCHAR(500) NULL,
  `is_required` TINYINT(1) NOT NULL DEFAULT 1,
  `status` ENUM('pending', 'uploaded', 'approved', 'rejected') NOT NULL DEFAULT 'pending',
  `document_url` TEXT NULL,
  `file_name` VARCHAR(255) NULL,
  `file_size` INT NULL,
  `file_format` VARCHAR(64) NULL,
  `uploaded_at` DATETIME NULL,
  `rejection_reason` TEXT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NULL ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_doc_req_items_req` (`document_request_id`),
  KEY `idx_doc_req_items_type` (`document_type`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
