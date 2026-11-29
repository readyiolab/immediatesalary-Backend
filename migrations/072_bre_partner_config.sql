CREATE TABLE IF NOT EXISTS tbl_bre_partner_config (
  id INT AUTO_INCREMENT PRIMARY KEY,
  nbfc_id VARCHAR(64) NOT NULL,
  version VARCHAR(16) NOT NULL,
  effective_from DATE NULL,
  config_json JSON NOT NULL,
  is_active TINYINT(1) DEFAULT 1,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uk_nbfc_version (nbfc_id, version),
  INDEX idx_nbfc_active (nbfc_id, is_active)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
