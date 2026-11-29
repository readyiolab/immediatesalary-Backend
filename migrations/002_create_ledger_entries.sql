
CREATE TABLE IF NOT EXISTS tbl_ledger_entries (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    transaction_id VARCHAR(100) NOT NULL, -- Logical group (e.g., "DISB-123", "REPAY-456")
    loan_application_id INT UNSIGNED,
    user_id INT UNSIGNED,
    account_type ENUM('asset', 'liability', 'equity', 'revenue', 'expense') NOT NULL,
    account_name VARCHAR(100) NOT NULL, -- e.g., 'Cash', 'Loan_Receivable', 'Interest_Income'
    debit DECIMAL(15, 2) DEFAULT 0.00,
    credit DECIMAL(15, 2) DEFAULT 0.00,
    entry_type VARCHAR(50) NOT NULL, -- e.g., 'DISBURSEMENT', 'REPAYMENT', 'PENALTY_ACCRUAL'
    description TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    admin_id INT UNSIGNED, -- Who triggered it
    INDEX idx_tx (transaction_id),
    INDEX idx_loan (loan_application_id),
    INDEX idx_account (account_name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
