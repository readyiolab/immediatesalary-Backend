-- Migration: Create User Activity Logs
-- Description: Table for tracking user activity and API calls.

DROP TABLE IF EXISTS tbl_user_activity_logs;
CREATE TABLE tbl_user_activity_logs (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    user_id INT UNSIGNED NOT NULL,
    activity_type ENUM('login', 'logout', 'api_call', 'failed_login', 'password_change', 'profile_update', 'register') NOT NULL,
    endpoint VARCHAR(255) DEFAULT NULL,
    method VARCHAR(10) DEFAULT NULL,
    ip_address VARCHAR(45) NOT NULL,
    user_agent TEXT DEFAULT NULL,
    location VARCHAR(255) DEFAULT NULL,
    status_code INT DEFAULT NULL,
    response_time INT DEFAULT NULL COMMENT 'milliseconds',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_user_id (user_id),
    INDEX idx_activity_type (activity_type),
    INDEX idx_created_at (created_at),
    CONSTRAINT fk_activity_user_id FOREIGN KEY (user_id) REFERENCES tbl_users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
