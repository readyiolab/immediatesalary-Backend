-- Migration 155: Loan Book MIS support columns + reporting indexes.
-- lender_loan_number: lender/NBFC (AARSH) loan number, entered by admins.
-- loan_cycle: customer loan cycle, stored once at disbursal so historical MIS stays stable.
-- contract_repayment_amount: original repayment due (prepayment rewrites total_repayment_amount).
-- Additive and idempotent (no DELIMITER; works with migrate.js statement splitter).

SET @exist := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_loan_applications' AND COLUMN_NAME = 'lender_loan_number');
SET @sqlstmt := IF(@exist = 0, 'ALTER TABLE `tbl_loan_applications` ADD COLUMN `lender_loan_number` VARCHAR(64) NULL DEFAULT NULL', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @exist := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_loan_applications' AND COLUMN_NAME = 'loan_cycle');
SET @sqlstmt := IF(@exist = 0, 'ALTER TABLE `tbl_loan_applications` ADD COLUMN `loan_cycle` INT NULL DEFAULT NULL', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @exist := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_loan_applications' AND COLUMN_NAME = 'contract_repayment_amount');
SET @sqlstmt := IF(@exist = 0, 'ALTER TABLE `tbl_loan_applications` ADD COLUMN `contract_repayment_amount` DECIMAL(12,2) NULL DEFAULT NULL', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- Indexes
SET @exist := (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_loan_applications' AND INDEX_NAME = 'idx_la_lender_loan_number');
SET @sqlstmt := IF(@exist = 0, 'ALTER TABLE `tbl_loan_applications` ADD INDEX `idx_la_lender_loan_number` (`lender_loan_number`)', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @exist := (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_loan_applications' AND INDEX_NAME = 'idx_la_disbursed_at');
SET @sqlstmt := IF(@exist = 0, 'ALTER TABLE `tbl_loan_applications` ADD INDEX `idx_la_disbursed_at` (`disbursed_at`)', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @exist := (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_loan_applications' AND INDEX_NAME = 'idx_la_user_disbursed');
SET @sqlstmt := IF(@exist = 0, 'ALTER TABLE `tbl_loan_applications` ADD INDEX `idx_la_user_disbursed` (`user_id`, `disbursed_at`)', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @exist := (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_ledger_entries' AND INDEX_NAME = 'idx_ledger_loan_acct_type');
SET @sqlstmt := IF(@exist = 0, 'ALTER TABLE `tbl_ledger_entries` ADD INDEX `idx_ledger_loan_acct_type` (`loan_application_id`, `account_name`, `entry_type`)', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @exist := (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_collection_punches' AND INDEX_NAME = 'idx_punch_loan_status');
SET @sqlstmt := IF(@exist = 0, 'ALTER TABLE `tbl_collection_punches` ADD INDEX `idx_punch_loan_status` (`loan_application_id`, `status`)', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- Backfill loan_cycle for disbursed loans (per customer, by disbursal order)
UPDATE `tbl_loan_applications` la
JOIN (
  SELECT t.id, t.rn FROM (
    SELECT id, ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY disbursed_at, id) AS rn
    FROM `tbl_loan_applications`
    WHERE disbursed_at IS NOT NULL
      AND application_status IN ('disbursed', 'closed', 'defaulted', 'overdue', 'settled')
  ) t
) x ON x.id = la.id
SET la.loan_cycle = x.rn
WHERE la.loan_cycle IS NULL;

-- Backfill contract_repayment_amount from the original offer, then current totals, then the schedule
UPDATE `tbl_loan_applications` la
LEFT JOIN (
  SELECT loan_application_id, SUM(amount) AS schedule_total
  FROM `tbl_repayments`
  GROUP BY loan_application_id
) r ON r.loan_application_id = la.id
SET la.contract_repayment_amount = COALESCE(
  NULLIF(CAST(IF(JSON_VALID(la.fee_breakdown), JSON_UNQUOTE(JSON_EXTRACT(la.fee_breakdown, '$._calculated.total_repayment')), NULL) AS DECIMAL(12,2)), 0),
  NULLIF(la.total_repayment_amount, 0),
  NULLIF(r.schedule_total, 0)
)
WHERE la.contract_repayment_amount IS NULL
  AND la.disbursed_at IS NOT NULL;
