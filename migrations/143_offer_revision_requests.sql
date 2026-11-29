-- 143: Customer requests to revise a sent loan offer (amount / tenure / note).
-- At most 2 requests per application; a re-sent offer resolves the pending one.
-- Safe to re-run.

CREATE TABLE IF NOT EXISTS `tbl_offer_revision_requests` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `loan_application_id` INT NOT NULL,
  `user_id` INT NOT NULL,
  `requested_amount` DECIMAL(12,2) DEFAULT NULL,
  `requested_tenure_days` INT DEFAULT NULL,
  `requested_repayment_date` DATE DEFAULT NULL,
  `customer_note` VARCHAR(500) DEFAULT NULL,
  `offer_snapshot` JSON DEFAULT NULL COMMENT 'Offer terms the customer saw when requesting',
  `status` ENUM('pending','resolved') NOT NULL DEFAULT 'pending',
  `resolved_by` INT DEFAULT NULL,
  `resolved_at` DATETIME DEFAULT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_offer_rev_app_status` (`loan_application_id`, `status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
