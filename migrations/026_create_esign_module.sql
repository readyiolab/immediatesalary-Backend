-- 026_create_esign_module.sql
-- Migration to support DigiO E-Sign tracking and document storage

-- Add/Update e-sign tracking columns in tbl_loan_applications
ALTER TABLE tbl_loan_applications 
MODIFY COLUMN esign_status ENUM('not_initiated', 'pending', 'sent', 'signed', 'completed', 'expired', 'rejected') DEFAULT 'not_initiated',
ADD COLUMN esign_request_id VARCHAR(100) NULL AFTER esign_status;
-- Note: esign_completed_at already exists from migration 012

-- Create e-sign documents tracking table
CREATE TABLE IF NOT EXISTS tbl_esign_documents (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    loan_application_id INT NOT NULL,
    document_type ENUM('sanction_letter', 'loan_agreement', 'combined_agreement') DEFAULT 'loan_agreement',
    esign_provider ENUM('digio', 'esign_direct') DEFAULT 'digio',
    esign_request_id VARCHAR(100) NOT NULL,
    esign_status VARCHAR(50) DEFAULT 'initiated',
    signed_document_url TEXT NULL,
    signed_at DATETIME NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_loan_app (loan_application_id),
    INDEX idx_request (esign_request_id),
    FOREIGN KEY (user_id) REFERENCES tbl_users(id) ON DELETE CASCADE,
    FOREIGN KEY (loan_application_id) REFERENCES tbl_loan_applications(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
