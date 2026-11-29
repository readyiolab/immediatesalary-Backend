-- AI credit decision audit trail (LangGraph pipeline output)
CREATE TABLE IF NOT EXISTS tbl_ai_credit_decisions (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  loan_application_id INT NOT NULL,
  application_number VARCHAR(32),
  verdict ENUM('APPROVE','REJECT','REFER') NOT NULL,
  confidence DECIMAL(4,3),
  risk_score TINYINT,
  routed_to ENUM('AUTO_DECISION','MANUAL_REVIEW'),
  factor_breakdown JSON,
  policy_citations JSON,
  suggested_terms JSON,
  reasoning_summary TEXT,
  bre_snapshot JSON,
  cibil_snapshot JSON,
  bank_snapshot JSON,
  retrieved_rules JSON,
  created_by INT,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_app (loan_application_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
