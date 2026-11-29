-- 018_dead_letter_queue.sql
-- Persistent storage for failed jobs (SMS, Email, Webhooks, etc.)
-- This allows admins to manually retry failed background tasks from the UI.

CREATE TABLE IF NOT EXISTS `tbl_dead_letter_queue` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `job_type` ENUM('sms', 'email', 'webhook', 'audit_event', 'other') NOT NULL,
  `queue_name` VARCHAR(100) DEFAULT NULL,
  `payload` JSON NOT NULL,
  `error_message` TEXT,
  `retry_count` INT DEFAULT 0,
  `status` ENUM('failed', 'retrying', 'resolved', 'purged') DEFAULT 'failed',
  `last_attempt_at` DATETIME DEFAULT CURRENT_TIMESTAMP,
  `created_at` DATETIME DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX `idx_dlq_status` (`status`),
  INDEX `idx_dlq_type` (`job_type`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Optional: Add a comment to describe the table purpose
ALTER TABLE `tbl_dead_letter_queue` COMMENT = 'Persistent storage for failed RabbitMQ jobs for manual intervention';
