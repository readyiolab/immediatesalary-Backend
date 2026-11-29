-- Migration 075: Covering indexes for remaining bottleneck queries
-- Complements existing indexes from 050/055/057/060/068

-- 1. Reference details: admin detail view lookups by loan_application_id
SET @idx = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_reference_details' AND index_name = 'idx_ref_loan_app');
SET @sql = IF(@idx = 0,
  'CREATE INDEX idx_ref_loan_app ON tbl_reference_details (loan_application_id, created_at)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 2. Video declarations: status lookup by loan_application_id (workflow gate queries)
SET @idx = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_video_declarations' AND index_name = 'idx_vd_loan_app');
SET @sql = IF(@idx = 0,
  'CREATE INDEX idx_vd_loan_app ON tbl_video_declarations (loan_application_id)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 3. Selfie uploads: latest selfie by user (ORDER BY id DESC LIMIT 1)
SET @idx = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_selfie_uploads' AND index_name = 'idx_selfie_user_id');
SET @sql = IF(@idx = 0,
  'CREATE INDEX idx_selfie_user_id ON tbl_selfie_uploads (user_id)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 4. PAN verifications: latest by user (ORDER BY id DESC LIMIT 1)
SET @idx = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_pan_verifications' AND index_name = 'idx_pan_user_id');
SET @sql = IF(@idx = 0,
  'CREATE INDEX idx_pan_user_id ON tbl_pan_verifications (user_id)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 5. eKYC verifications: latest by user (ORDER BY id DESC LIMIT 1)
SET @idx = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_ekyc_verifications' AND index_name = 'idx_ekyc_user_id');
SET @sql = IF(@idx = 0,
  'CREATE INDEX idx_ekyc_user_id ON tbl_ekyc_verifications (user_id)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 6. Settlement requests: active settlement by app + status
SET @idx = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_settlement_requests' AND index_name = 'idx_settlement_app_status');
SET @sql = IF(@idx = 0,
  'CREATE INDEX idx_settlement_app_status ON tbl_settlement_requests (loan_application_id, status)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 7. Mandate registrations: latest by loan_application_id
SET @idx = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_mandate_registrations' AND index_name = 'idx_mandate_loan_app');
SET @sql = IF(@idx = 0,
  'CREATE INDEX idx_mandate_loan_app ON tbl_mandate_registrations (loan_application_id)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 8. UAN verifications: latest by application_id
SET @idx = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'tbl_uan_verifications' AND index_name = 'idx_uan_app_id');
SET @sql = IF(@idx = 0,
  'CREATE INDEX idx_uan_app_id ON tbl_uan_verifications (application_id)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
