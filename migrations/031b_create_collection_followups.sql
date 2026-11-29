-- Migration: 031b_create_collection_followups.sql
-- Description: Creates the baseline table for collection follow-ups required by migration 032.

CREATE TABLE IF NOT EXISTS `tbl_collection_followups` (
    `id` INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    `loan_application_id` INT UNSIGNED NOT NULL,
    `admin_id` INT UNSIGNED NOT NULL,
    `follow_up_type` ENUM('call', 'sms', 'email', 'whatsapp', 'field_visit', 'legal_notice') DEFAULT 'call',
    `follow_up_status` ENUM('pending', 'completed', 'cancelled') DEFAULT 'completed',
    `contact_attempts` INT DEFAULT 1,
    `is_reachable` TINYINT(1) DEFAULT 1,
    `remarks` TEXT DEFAULT NULL,
    `next_follow_up_date` DATETIME DEFAULT NULL,
    `created_at` DATETIME DEFAULT CURRENT_TIMESTAMP,
    `updated_at` DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    CONSTRAINT `fk_followup_loan` FOREIGN KEY (`loan_application_id`) REFERENCES `tbl_loan_applications` (`id`) ON DELETE CASCADE,
    CONSTRAINT `fk_followup_admin` FOREIGN KEY (`admin_id`) REFERENCES `tbl_admins` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `tbl_collection_remarks` (
    `id` INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    `loan_application_id` INT UNSIGNED NOT NULL,
    `admin_id` INT UNSIGNED NOT NULL,
    `remark_type` ENUM('general', 'promise_to_pay', 'dispute', 'escalation', 'payment_received') DEFAULT 'general',
    `remarks` TEXT NOT NULL,
    `created_at` DATETIME DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT `fk_remarks_loan` FOREIGN KEY (`loan_application_id`) REFERENCES `tbl_loan_applications` (`id`) ON DELETE CASCADE,
    CONSTRAINT `fk_remarks_admin` FOREIGN KEY (`admin_id`) REFERENCES `tbl_admins` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
