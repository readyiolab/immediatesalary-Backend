-- Migration: Collection Performance Indexes
-- Fixes extreme slowness in Collection module API calls by optimizing query lookup paths

-- 1. Index on repayments (used by getOverdueRepayments)
ALTER TABLE `tbl_repayments` ADD INDEX `idx_status_due_date` (`status`, `due_date`);

-- 2. Index on collection PTP (used by getPTPs)
ALTER TABLE `tbl_collection_ptp` ADD INDEX `idx_ptp_status_date` (`ptp_status`, `promise_date`);
ALTER TABLE `tbl_collection_ptp` ADD INDEX `idx_ptp_loan_app` (`loan_application_id`);

-- 3. Index on settlement requests (used by getSettlements)
ALTER TABLE `tbl_settlement_requests` ADD INDEX `idx_sr_status` (`status`);
ALTER TABLE `tbl_settlement_requests` ADD INDEX `idx_sr_loan_app` (`loan_application_id`);

-- 4. Index on collection followups
ALTER TABLE `tbl_collection_followups` ADD INDEX `idx_cf_status` (`follow_up_status`);
