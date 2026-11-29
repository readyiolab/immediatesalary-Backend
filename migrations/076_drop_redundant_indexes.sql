-- Migration 076: Drop redundant indexes
--
-- Successive "performance index" migrations (014, 040, 041, 042, 045, 075, ...) each
-- added indexes without checking for an existing equivalent under a different name,
-- leaving indexes MySQL can never choose: an identical or wider index already covers
-- them. They cost write throughput and buffer pool and buy nothing. Measured on
-- tbl_loan_applications (25 -> 15 indexes): bulk insert 7,914 -> 12,433 rows/sec.
--
-- Two kinds are dropped:
--   * exact duplicate  - same columns, same order, as another index
--   * leftmost prefix  - a leading subset of a wider index, which the optimizer and
--                        any FK constraint can use instead
--
-- PRIMARY and UNIQUE indexes are never touched.
--
-- SAFETY: each drop is guarded on the KEEPER index actually existing on THIS database
-- with the expected columns in the expected positions. Environments drift — an index
-- that is a harmless duplicate on one DB may be the only index backing a foreign key
-- on another, and dropping it there fails with errno 1553. If the keeper is missing,
-- the drop is skipped rather than attempted. Re-running is always a no-op.


-- tbl_admin_activity_logs.idx_activity_created_at (created_at) -- exact duplicate of idx_aal_created_at
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_admin_activity_logs' AND index_name = 'idx_activity_created_at');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_admin_activity_logs' AND index_name = 'idx_aal_created_at'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'created_at')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 1,
  'ALTER TABLE tbl_admin_activity_logs DROP INDEX `idx_activity_created_at`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_admin_activity_logs.idx_admin_id (admin_id) -- exact duplicate of idx_activity_admin_id
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_admin_activity_logs' AND index_name = 'idx_admin_id');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_admin_activity_logs' AND index_name = 'idx_activity_admin_id'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'admin_id')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 1,
  'ALTER TABLE tbl_admin_activity_logs DROP INDEX `idx_admin_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_admin_activity_logs.idx_created_at (created_at) -- exact duplicate of idx_aal_created_at
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_admin_activity_logs' AND index_name = 'idx_created_at');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_admin_activity_logs' AND index_name = 'idx_aal_created_at'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'created_at')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 1,
  'ALTER TABLE tbl_admin_activity_logs DROP INDEX `idx_created_at`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_admin_activity_logs.idx_activity_admin_id (admin_id) -- leftmost prefix of idx_admin_action_created (admin_id,action_type,created_at)
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_admin_activity_logs' AND index_name = 'idx_activity_admin_id');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_admin_activity_logs' AND index_name = 'idx_admin_action_created'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'admin_id') OR (SEQ_IN_INDEX = 2 AND COLUMN_NAME = 'action_type') OR (SEQ_IN_INDEX = 3 AND COLUMN_NAME = 'created_at')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 3,
  'ALTER TABLE tbl_admin_activity_logs DROP INDEX `idx_activity_admin_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_admin_activity_logs.idx_target_lookup (target_table,target_id) -- leftmost prefix of idx_aal_target (target_table,target_id,id)
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_admin_activity_logs' AND index_name = 'idx_target_lookup');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_admin_activity_logs' AND index_name = 'idx_aal_target'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'target_table') OR (SEQ_IN_INDEX = 2 AND COLUMN_NAME = 'target_id') OR (SEQ_IN_INDEX = 3 AND COLUMN_NAME = 'id')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 3,
  'ALTER TABLE tbl_admin_activity_logs DROP INDEX `idx_target_lookup`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_application_steps.idx_steps_loan_app_id (loan_application_id) -- exact duplicate of idx_loan_app
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_application_steps' AND index_name = 'idx_steps_loan_app_id');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_application_steps' AND index_name = 'idx_loan_app'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'loan_application_id')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 1,
  'ALTER TABLE tbl_application_steps DROP INDEX `idx_steps_loan_app_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_bank_statements.idx_bs_loan_app_id (loan_application_id) -- exact duplicate of idx_bank_statements_loan_app
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_bank_statements' AND index_name = 'idx_bs_loan_app_id');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_bank_statements' AND index_name = 'idx_bank_statements_loan_app'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'loan_application_id')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 1,
  'ALTER TABLE tbl_bank_statements DROP INDEX `idx_bs_loan_app_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_bank_statements.idx_bank_statements_loan_app (loan_application_id) -- leftmost prefix of idx_bs_loan_app_created (loan_application_id,created_at)
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_bank_statements' AND index_name = 'idx_bank_statements_loan_app');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_bank_statements' AND index_name = 'idx_bs_loan_app_created'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'loan_application_id') OR (SEQ_IN_INDEX = 2 AND COLUMN_NAME = 'created_at')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 2,
  'ALTER TABLE tbl_bank_statements DROP INDEX `idx_bank_statements_loan_app`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_bre_evaluations.idx_eval_loan_app_id (loan_application_id) -- exact duplicate of idx_application
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_bre_evaluations' AND index_name = 'idx_eval_loan_app_id');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_bre_evaluations' AND index_name = 'idx_application'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'loan_application_id')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 1,
  'ALTER TABLE tbl_bre_evaluations DROP INDEX `idx_eval_loan_app_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_bre_evaluations.idx_user (user_id) -- exact duplicate of idx_eval_user_id
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_bre_evaluations' AND index_name = 'idx_user');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_bre_evaluations' AND index_name = 'idx_eval_user_id'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'user_id')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 1,
  'ALTER TABLE tbl_bre_evaluations DROP INDEX `idx_user`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_bre_evaluations.idx_application (loan_application_id) -- leftmost prefix of idx_bre_app_evaluated (loan_application_id,evaluated_at)
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_bre_evaluations' AND index_name = 'idx_application');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_bre_evaluations' AND index_name = 'idx_bre_app_evaluated'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'loan_application_id') OR (SEQ_IN_INDEX = 2 AND COLUMN_NAME = 'evaluated_at')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 2,
  'ALTER TABLE tbl_bre_evaluations DROP INDEX `idx_application`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_call_logs.idx_call_logs_app_id (application_id) -- exact duplicate of idx_app_id
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_call_logs' AND index_name = 'idx_call_logs_app_id');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_call_logs' AND index_name = 'idx_app_id'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'application_id')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 1,
  'ALTER TABLE tbl_call_logs DROP INDEX `idx_call_logs_app_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_call_logs.idx_app_id (application_id) -- leftmost prefix of idx_call_app_id (application_id,created_at)
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_call_logs' AND index_name = 'idx_app_id');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_call_logs' AND index_name = 'idx_call_app_id'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'application_id') OR (SEQ_IN_INDEX = 2 AND COLUMN_NAME = 'created_at')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 2,
  'ALTER TABLE tbl_call_logs DROP INDEX `idx_app_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_collection_ptp.idx_ptp_loan_app (loan_application_id) -- exact duplicate of idx_ptp_loan
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_collection_ptp' AND index_name = 'idx_ptp_loan_app');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_collection_ptp' AND index_name = 'idx_ptp_loan'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'loan_application_id')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 1,
  'ALTER TABLE tbl_collection_ptp DROP INDEX `idx_ptp_loan_app`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_collection_ptp.idx_ptp_status (ptp_status) -- leftmost prefix of idx_ptp_status_date (ptp_status,promise_date)
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_collection_ptp' AND index_name = 'idx_ptp_status');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_collection_ptp' AND index_name = 'idx_ptp_status_date'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'ptp_status') OR (SEQ_IN_INDEX = 2 AND COLUMN_NAME = 'promise_date')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 2,
  'ALTER TABLE tbl_collection_ptp DROP INDEX `idx_ptp_status`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_disbursal_bank_details.idx_user_id (user_id) -- exact duplicate of idx_dbd_user_id
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_disbursal_bank_details' AND index_name = 'idx_user_id');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_disbursal_bank_details' AND index_name = 'idx_dbd_user_id'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'user_id')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 1,
  'ALTER TABLE tbl_disbursal_bank_details DROP INDEX `idx_user_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_disbursal_bank_details.idx_dbd_user_id (user_id) -- leftmost prefix of idx_dbd_user_primary (user_id,is_primary)
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_disbursal_bank_details' AND index_name = 'idx_dbd_user_id');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_disbursal_bank_details' AND index_name = 'idx_dbd_user_primary'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'user_id') OR (SEQ_IN_INDEX = 2 AND COLUMN_NAME = 'is_primary')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 2,
  'ALTER TABLE tbl_disbursal_bank_details DROP INDEX `idx_dbd_user_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_ekyc_verifications.idx_user_id (user_id) -- leftmost prefix of idx_ekyc_user_latest (user_id,id)
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_ekyc_verifications' AND index_name = 'idx_user_id');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_ekyc_verifications' AND index_name = 'idx_ekyc_user_latest'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'user_id') OR (SEQ_IN_INDEX = 2 AND COLUMN_NAME = 'id')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 2,
  'ALTER TABLE tbl_ekyc_verifications DROP INDEX `idx_user_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_esign_documents.idx_loan_app (loan_application_id) -- exact duplicate of idx_esign_loan_app_id
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_esign_documents' AND index_name = 'idx_loan_app');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_esign_documents' AND index_name = 'idx_esign_loan_app_id'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'loan_application_id')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 1,
  'ALTER TABLE tbl_esign_documents DROP INDEX `idx_loan_app`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_esign_documents.idx_esign_loan_app_id (loan_application_id) -- leftmost prefix of idx_esign_loan_app_created (loan_application_id,created_at)
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_esign_documents' AND index_name = 'idx_esign_loan_app_id');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_esign_documents' AND index_name = 'idx_esign_loan_app_created'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'loan_application_id') OR (SEQ_IN_INDEX = 2 AND COLUMN_NAME = 'created_at')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 2,
  'ALTER TABLE tbl_esign_documents DROP INDEX `idx_esign_loan_app_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_loan_applications.idx_la_assigned_status (assigned_to,application_status) -- exact duplicate of idx_assigned_to_status
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_loan_applications' AND index_name = 'idx_la_assigned_status');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_loan_applications' AND index_name = 'idx_assigned_to_status'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'assigned_to') OR (SEQ_IN_INDEX = 2 AND COLUMN_NAME = 'application_status')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 2,
  'ALTER TABLE tbl_loan_applications DROP INDEX `idx_la_assigned_status`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_loan_applications.idx_loan_status (application_status) -- exact duplicate of idx_application_status
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_loan_applications' AND index_name = 'idx_loan_status');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_loan_applications' AND index_name = 'idx_application_status'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'application_status')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 1,
  'ALTER TABLE tbl_loan_applications DROP INDEX `idx_loan_status`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_loan_applications.idx_loan_status_date (application_status,created_at) -- exact duplicate of idx_la_status_created
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_loan_applications' AND index_name = 'idx_loan_status_date');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_loan_applications' AND index_name = 'idx_la_status_created'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'application_status') OR (SEQ_IN_INDEX = 2 AND COLUMN_NAME = 'created_at')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 2,
  'ALTER TABLE tbl_loan_applications DROP INDEX `idx_loan_status_date`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_loan_applications.idx_status (application_status) -- exact duplicate of idx_application_status
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_loan_applications' AND index_name = 'idx_status');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_loan_applications' AND index_name = 'idx_application_status'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'application_status')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 1,
  'ALTER TABLE tbl_loan_applications DROP INDEX `idx_status`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_loan_applications.idx_user_id (user_id) -- exact duplicate of idx_loan_user_id
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_loan_applications' AND index_name = 'idx_user_id');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_loan_applications' AND index_name = 'idx_loan_user_id'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'user_id')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 1,
  'ALTER TABLE tbl_loan_applications DROP INDEX `idx_user_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_loan_applications.idx_application_status (application_status) -- leftmost prefix of idx_la_status_created (application_status,created_at)
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_loan_applications' AND index_name = 'idx_application_status');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_loan_applications' AND index_name = 'idx_la_status_created'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'application_status') OR (SEQ_IN_INDEX = 2 AND COLUMN_NAME = 'created_at')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 2,
  'ALTER TABLE tbl_loan_applications DROP INDEX `idx_application_status`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_loan_applications.idx_assigned_to (assigned_to) -- leftmost prefix of idx_assigned_to_status (assigned_to,application_status)
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_loan_applications' AND index_name = 'idx_assigned_to');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_loan_applications' AND index_name = 'idx_assigned_to_status'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'assigned_to') OR (SEQ_IN_INDEX = 2 AND COLUMN_NAME = 'application_status')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 2,
  'ALTER TABLE tbl_loan_applications DROP INDEX `idx_assigned_to`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_loan_applications.idx_assigned_to_status (assigned_to,application_status) -- leftmost prefix of idx_unassigned_apps (assigned_to,application_status,created_at)
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_loan_applications' AND index_name = 'idx_assigned_to_status');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_loan_applications' AND index_name = 'idx_unassigned_apps'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'assigned_to') OR (SEQ_IN_INDEX = 2 AND COLUMN_NAME = 'application_status') OR (SEQ_IN_INDEX = 3 AND COLUMN_NAME = 'created_at')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 3,
  'ALTER TABLE tbl_loan_applications DROP INDEX `idx_assigned_to_status`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_loan_applications.idx_loan_user_id (user_id) -- leftmost prefix of idx_la_user_status_created (user_id,application_status,created_at)
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_loan_applications' AND index_name = 'idx_loan_user_id');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_loan_applications' AND index_name = 'idx_la_user_status_created'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'user_id') OR (SEQ_IN_INDEX = 2 AND COLUMN_NAME = 'application_status') OR (SEQ_IN_INDEX = 3 AND COLUMN_NAME = 'created_at')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 3,
  'ALTER TABLE tbl_loan_applications DROP INDEX `idx_loan_user_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_loan_applications.idx_loan_user_status (user_id,application_status) -- leftmost prefix of idx_la_user_status_created (user_id,application_status,created_at)
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_loan_applications' AND index_name = 'idx_loan_user_status');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_loan_applications' AND index_name = 'idx_la_user_status_created'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'user_id') OR (SEQ_IN_INDEX = 2 AND COLUMN_NAME = 'application_status') OR (SEQ_IN_INDEX = 3 AND COLUMN_NAME = 'created_at')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 3,
  'ALTER TABLE tbl_loan_applications DROP INDEX `idx_loan_user_status`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_mandate_registrations.idx_mandate_loan_app_id (loan_application_id) -- exact duplicate of idx_mandate_app
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_mandate_registrations' AND index_name = 'idx_mandate_loan_app_id');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_mandate_registrations' AND index_name = 'idx_mandate_app'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'loan_application_id')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 1,
  'ALTER TABLE tbl_mandate_registrations DROP INDEX `idx_mandate_loan_app_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_pan_verifications.idx_pan_user_id (user_id) -- exact duplicate of fk_pan_user
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_pan_verifications' AND index_name = 'idx_pan_user_id');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_pan_verifications' AND index_name = 'fk_pan_user'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'user_id')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 1,
  'ALTER TABLE tbl_pan_verifications DROP INDEX `idx_pan_user_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_reference_details.idx_ref_loan_app_id (loan_application_id) -- exact duplicate of idx_loan_app
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_reference_details' AND index_name = 'idx_ref_loan_app_id');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_reference_details' AND index_name = 'idx_loan_app'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'loan_application_id')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 1,
  'ALTER TABLE tbl_reference_details DROP INDEX `idx_ref_loan_app_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_refresh_tokens.idx_admin_token_v2 (admin_id,token) -- exact duplicate of idx_admin_token
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_refresh_tokens' AND index_name = 'idx_admin_token_v2');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_refresh_tokens' AND index_name = 'idx_admin_token'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'admin_id') OR (SEQ_IN_INDEX = 2 AND COLUMN_NAME = 'token')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 2,
  'ALTER TABLE tbl_refresh_tokens DROP INDEX `idx_admin_token_v2`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_refresh_tokens.idx_admin_id (admin_id) -- leftmost prefix of idx_admin_token (admin_id,token)
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_refresh_tokens' AND index_name = 'idx_admin_id');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_refresh_tokens' AND index_name = 'idx_admin_token'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'admin_id') OR (SEQ_IN_INDEX = 2 AND COLUMN_NAME = 'token')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 2,
  'ALTER TABLE tbl_refresh_tokens DROP INDEX `idx_admin_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_refresh_tokens.idx_user_id (user_id) -- leftmost prefix of idx_user_token (user_id,token)
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_refresh_tokens' AND index_name = 'idx_user_id');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_refresh_tokens' AND index_name = 'idx_user_token'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'user_id') OR (SEQ_IN_INDEX = 2 AND COLUMN_NAME = 'token')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 2,
  'ALTER TABLE tbl_refresh_tokens DROP INDEX `idx_user_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_repayments.idx_status (status) -- exact duplicate of idx_repayment_status
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_repayments' AND index_name = 'idx_status');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_repayments' AND index_name = 'idx_repayment_status'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'status')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 1,
  'ALTER TABLE tbl_repayments DROP INDEX `idx_status`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_repayments.idx_repayment_status (status) -- leftmost prefix of idx_status_due_date (status,due_date)
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_repayments' AND index_name = 'idx_repayment_status');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_repayments' AND index_name = 'idx_status_due_date'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'status') OR (SEQ_IN_INDEX = 2 AND COLUMN_NAME = 'due_date')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 2,
  'ALTER TABLE tbl_repayments DROP INDEX `idx_repayment_status`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_residence_proofs.idx_rp_loan_app_id (loan_application_id) -- exact duplicate of idx_loan_app
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_residence_proofs' AND index_name = 'idx_rp_loan_app_id');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_residence_proofs' AND index_name = 'idx_loan_app'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'loan_application_id')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 1,
  'ALTER TABLE tbl_residence_proofs DROP INDEX `idx_rp_loan_app_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_residence_proofs.idx_loan_app (loan_application_id) -- leftmost prefix of idx_rp_loan_app_created (loan_application_id,created_at)
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_residence_proofs' AND index_name = 'idx_loan_app');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_residence_proofs' AND index_name = 'idx_rp_loan_app_created'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'loan_application_id') OR (SEQ_IN_INDEX = 2 AND COLUMN_NAME = 'created_at')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 2,
  'ALTER TABLE tbl_residence_proofs DROP INDEX `idx_loan_app`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_salary_slips.idx_ss_loan_app_id (loan_application_id) -- exact duplicate of idx_salary_slips_app_id
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_salary_slips' AND index_name = 'idx_ss_loan_app_id');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_salary_slips' AND index_name = 'idx_salary_slips_app_id'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'loan_application_id')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 1,
  'ALTER TABLE tbl_salary_slips DROP INDEX `idx_ss_loan_app_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_salary_slips.loan_application_id (loan_application_id) -- exact duplicate of idx_salary_slips_app_id
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_salary_slips' AND index_name = 'loan_application_id');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_salary_slips' AND index_name = 'idx_salary_slips_app_id'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'loan_application_id')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 1,
  'ALTER TABLE tbl_salary_slips DROP INDEX `loan_application_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_salary_slips.idx_salary_slips_app_id (loan_application_id) -- leftmost prefix of idx_ss_loan_app_created (loan_application_id,created_at)
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_salary_slips' AND index_name = 'idx_salary_slips_app_id');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_salary_slips' AND index_name = 'idx_ss_loan_app_created'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'loan_application_id') OR (SEQ_IN_INDEX = 2 AND COLUMN_NAME = 'created_at')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 2,
  'ALTER TABLE tbl_salary_slips DROP INDEX `idx_salary_slips_app_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_selfie_uploads.idx_user_id (user_id) -- exact duplicate of idx_selfie_user_id
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_selfie_uploads' AND index_name = 'idx_user_id');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_selfie_uploads' AND index_name = 'idx_selfie_user_id'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'user_id')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 1,
  'ALTER TABLE tbl_selfie_uploads DROP INDEX `idx_user_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_settlement_requests.idx_sr_loan_app (loan_application_id) -- exact duplicate of idx_settle_loan
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_settlement_requests' AND index_name = 'idx_sr_loan_app');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_settlement_requests' AND index_name = 'idx_settle_loan'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'loan_application_id')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 1,
  'ALTER TABLE tbl_settlement_requests DROP INDEX `idx_sr_loan_app`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_settlement_requests.idx_sr_status (status) -- exact duplicate of idx_settle_status
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_settlement_requests' AND index_name = 'idx_sr_status');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_settlement_requests' AND index_name = 'idx_settle_status'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'status')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 1,
  'ALTER TABLE tbl_settlement_requests DROP INDEX `idx_sr_status`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_user_activity_logs.idx_user_id (user_id) -- exact duplicate of idx_ual_user_id
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_user_activity_logs' AND index_name = 'idx_user_id');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_user_activity_logs' AND index_name = 'idx_ual_user_id'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'user_id')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 1,
  'ALTER TABLE tbl_user_activity_logs DROP INDEX `idx_user_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_user_activity_logs.idx_activity_type (activity_type) -- leftmost prefix of idx_activity_type_created (activity_type,created_at)
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_user_activity_logs' AND index_name = 'idx_activity_type');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_user_activity_logs' AND index_name = 'idx_activity_type_created'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'activity_type') OR (SEQ_IN_INDEX = 2 AND COLUMN_NAME = 'created_at')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 2,
  'ALTER TABLE tbl_user_activity_logs DROP INDEX `idx_activity_type`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_user_profiles.idx_up_eligibility (eligibility_status) -- exact duplicate of idx_eligibility
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_user_profiles' AND index_name = 'idx_up_eligibility');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_user_profiles' AND index_name = 'idx_eligibility'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'eligibility_status')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 1,
  'ALTER TABLE tbl_user_profiles DROP INDEX `idx_up_eligibility`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_users.idx_user_role (role) -- exact duplicate of idx_role
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_users' AND index_name = 'idx_user_role');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_users' AND index_name = 'idx_role'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'role')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 1,
  'ALTER TABLE tbl_users DROP INDEX `idx_user_role`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_users.idx_user_status (status) -- exact duplicate of idx_status
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_users' AND index_name = 'idx_user_status');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_users' AND index_name = 'idx_status'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'status')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 1,
  'ALTER TABLE tbl_users DROP INDEX `idx_user_status`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_users.idx_status (status) -- leftmost prefix of idx_user_status_login (status,last_login)
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_users' AND index_name = 'idx_status');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_users' AND index_name = 'idx_user_status_login'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'status') OR (SEQ_IN_INDEX = 2 AND COLUMN_NAME = 'last_login')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 2,
  'ALTER TABLE tbl_users DROP INDEX `idx_status`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_video_declarations.idx_vd_loan_app_id_opt (loan_application_id) -- exact duplicate of idx_vd_loan_app_id
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_video_declarations' AND index_name = 'idx_vd_loan_app_id_opt');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_video_declarations' AND index_name = 'idx_vd_loan_app_id'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'loan_application_id')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 1,
  'ALTER TABLE tbl_video_declarations DROP INDEX `idx_vd_loan_app_id_opt`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_video_declarations.idx_video_app_id (loan_application_id) -- exact duplicate of idx_vd_loan_app_id
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_video_declarations' AND index_name = 'idx_video_app_id');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_video_declarations' AND index_name = 'idx_vd_loan_app_id'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'loan_application_id')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 1,
  'ALTER TABLE tbl_video_declarations DROP INDEX `idx_video_app_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_video_declarations.idx_video_status (status) -- exact duplicate of idx_vd_status
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_video_declarations' AND index_name = 'idx_video_status');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_video_declarations' AND index_name = 'idx_vd_status'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'status')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 1,
  'ALTER TABLE tbl_video_declarations DROP INDEX `idx_video_status`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_video_declarations.idx_video_user_id (user_id) -- exact duplicate of idx_vd_user_id
SET @drop_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_video_declarations' AND index_name = 'idx_video_user_id');
SET @keeper_ok = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_video_declarations' AND index_name = 'idx_vd_user_id'
    AND ((SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'user_id')));
SET @sql = IF(@drop_exists > 0 AND @keeper_ok = 1,
  'ALTER TABLE tbl_video_declarations DROP INDEX `idx_video_user_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
