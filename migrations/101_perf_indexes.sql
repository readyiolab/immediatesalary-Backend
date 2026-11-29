-- Migration 101: Performance indexes
-- Adds missing composite indexes identified during performance audit.

SET FOREIGN_KEY_CHECKS=0;

-- 1. tbl_collection_followups: support GROUP BY loan_application_id + is_visit_required filter
--    used in getCollectionDashboard visitRequired count and getOverdueRepayments derived table.
SET @idx1 = (
    SELECT COUNT(*) FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE()
      AND TABLE_NAME = 'tbl_collection_followups'
      AND INDEX_NAME = 'idx_cf_loan_visit'
);
SET @sql1 = IF(@idx1 = 0,
    'ALTER TABLE tbl_collection_followups ADD INDEX idx_cf_loan_visit (loan_application_id, is_visit_required)',
    'SELECT ''idx_cf_loan_visit already exists'''
);
PREPARE stmt1 FROM @sql1; EXECUTE stmt1; DEALLOCATE PREPARE stmt1;

-- 2. tbl_application_review_rounds: support ORDER BY created_at DESC, id DESC for getWorkflowHistory
SET @idx2 = (
    SELECT COUNT(*) FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE()
      AND TABLE_NAME = 'tbl_application_review_rounds'
      AND INDEX_NAME = 'idx_arr_app_created'
);
SET @sql2 = IF(@idx2 = 0,
    'ALTER TABLE tbl_application_review_rounds ADD INDEX idx_arr_app_created (application_id, created_at, id)',
    'SELECT ''idx_arr_app_created already exists'''
);
PREPARE stmt2 FROM @sql2; EXECUTE stmt2; DEALLOCATE PREPARE stmt2;

-- 3. tbl_repayments: ensure (status, paid_at) composite index exists for sargable
--    paid_at range filter used in getCollectionDashboard collected-period query.
SET @idx3 = (
    SELECT COUNT(*) FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE()
      AND TABLE_NAME = 'tbl_repayments'
      AND INDEX_NAME = 'idx_rep_status_paid_at_comp'
);
SET @sql3 = IF(@idx3 = 0,
    'ALTER TABLE tbl_repayments ADD INDEX idx_rep_status_paid_at_comp (status, paid_at)',
    'SELECT ''idx_rep_status_paid_at_comp already exists'''
);
PREPARE stmt3 FROM @sql3; EXECUTE stmt3; DEALLOCATE PREPARE stmt3;

SET FOREIGN_KEY_CHECKS=1;
