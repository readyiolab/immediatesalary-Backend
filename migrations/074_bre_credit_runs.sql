CREATE TABLE IF NOT EXISTS tbl_bre_credit_runs (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  loan_application_id INT NOT NULL,
  application_number VARCHAR(32) NULL,
  nbfc_id VARCHAR(64) NOT NULL,
  config_version VARCHAR(16) NULL,
  graph_thread_id VARCHAR(64) NULL,
  cibil_band ENUM('excellent','medium','low','ntc') NULL,
  aa_cleanliness ENUM('clean','borderline','dirty') NULL,
  aa_consent_status VARCHAR(32) NULL,
  final_verdict ENUM(
    'PRE_APPROVED','APPROVED','MANUAL_REVIEW','REJECTED',
    'AWAITING_AA_CONSENT','AA_CONSENT_TIMEOUT'
  ) NULL,
  approved_amount DECIMAL(14,2) NULL,
  approved_roi DECIMAL(8,4) NULL,
  approved_tenure_months INT NULL,
  requires_guarantor TINYINT(1) DEFAULT 0,
  reasoning_trail JSON NULL,
  cibil_snapshot JSON NULL,
  aa_snapshot JSON NULL,
  suggested_terms JSON NULL,
  created_by INT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_app (loan_application_id),
  INDEX idx_verdict (final_verdict),
  INDEX idx_thread (graph_thread_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
