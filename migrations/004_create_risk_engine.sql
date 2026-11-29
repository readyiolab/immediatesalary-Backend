
-- Migration: Create Risk Engine Tables
-- Description: Tables for tracking velocity, linkage, and blocking fraudulent entities.

-- 1. Risk Events Table (Forensic record of suspicious activity)
CREATE TABLE IF NOT EXISTS tbl_risk_events (
    id INT AUTO_INCREMENT PRIMARY KEY,
    uuid CHAR(36) NOT NULL UNIQUE,
    risk_type ENUM('velocity_signup', 'velocity_login', 'velocity_loan', 'linkage_pan', 'linkage_bank', 'linkage_device', 'suspicious_ip', 'bre_failure') NOT NULL,
    severity ENUM('low', 'medium', 'high', 'critical') NOT NULL DEFAULT 'low',
    user_id INT NULL,
    related_id INT NULL,
    identifier_type ENUM('ip', 'device_id', 'pan', 'bank_account', 'mobile', 'email') NOT NULL,
    identifier_value VARCHAR(255) NOT NULL,
    details JSON NULL,
    is_blocked TINYINT(1) DEFAULT 0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_identifier (identifier_type, identifier_value),
    INDEX idx_user_risk (user_id),
    INDEX idx_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 2. Blocked Identifiers (Whitelist/Blacklist for entities)
CREATE TABLE IF NOT EXISTS tbl_blocked_identifiers (
    id INT AUTO_INCREMENT PRIMARY KEY,
    identifier_type ENUM('ip', 'device_id', 'pan', 'bank_account', 'mobile', 'email') NOT NULL,
    identifier_value VARCHAR(255) NOT NULL,
    reason TEXT NULL,
    is_active TINYINT(1) DEFAULT 1,
    blocked_by INT NULL, -- admin_id
    expires_at TIMESTAMP NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE INDEX unq_block (identifier_type, identifier_value),
    INDEX idx_active (is_active)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
