
CREATE TABLE IF NOT EXISTS tbl_idempotency_keys (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    idempotency_key VARCHAR(255) NOT NULL UNIQUE,
    user_id INT UNSIGNED,
    admin_id INT UNSIGNED,
    request_method VARCHAR(10) NOT NULL,
    request_endpoint VARCHAR(255) NOT NULL,
    response_status INT NOT NULL,
    response_body JSON,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    expires_at DATETIME,
    INDEX idx_key (idempotency_key),
    INDEX idx_expires (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
