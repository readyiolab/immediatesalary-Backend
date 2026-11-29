CREATE TABLE IF NOT EXISTS tbl_aa_consent_sessions (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  loan_application_id INT NOT NULL,
  user_id INT NOT NULL,
  consent_id VARCHAR(128) NULL,
  status ENUM('pending','granted','denied','timeout') DEFAULT 'pending',
  initiated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  expires_at TIMESTAMP NULL,
  granted_at TIMESTAMP NULL,
  graph_thread_id VARCHAR(64) NULL,
  INDEX idx_app (loan_application_id),
  INDEX idx_consent (consent_id),
  INDEX idx_thread (graph_thread_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
