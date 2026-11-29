
-- Migration: Create Event Stream Table
-- This table stores immutable snapshots of critical state changes for audit and reconstruction.

CREATE TABLE IF NOT EXISTS `tbl_event_stream` (
    `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
    `event_uuid` CHAR(36) NOT NULL UNIQUE,
    `event_type` VARCHAR(50) NOT NULL, -- e.g., LOAN_SUBMITTED, STATUS_CHANGED, DISBURSEMENT_COMPLETED
    `target_table` VARCHAR(50) NOT NULL, -- e.g., tbl_loan_applications
    `target_id` INT NOT NULL,
    `user_id` INT DEFAULT NULL,
    `admin_id` INT DEFAULT NULL,
    `payload` JSON NOT NULL, -- The data associated with the event
    `metadata` JSON DEFAULT NULL, -- System metadata (IP, User Agent, etc.)
    `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX `idx_target` (`target_table`, `target_id`),
    INDEX `idx_event_type` (`event_type`),
    INDEX `idx_user_id` (`user_id`),
    INDEX `idx_created_at` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
