-- Migration 081: Drop unused admin Review-tab columns from verification tables.
-- Keep wf_status / wf_reason_code / wf_retry_* / wf_editable_fields / etc. —
-- those power DigiO KYC + customer retry/block flows in kycService.
--
-- Safe drop pattern (works with migrate.js statement splitter; no DELIMITER).

-- tbl_pan_verifications
SET @exist := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_pan_verifications' AND COLUMN_NAME = 'wf_admin_message');
SET @sqlstmt := IF(@exist > 0, 'ALTER TABLE `tbl_pan_verifications` DROP COLUMN `wf_admin_message`', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @exist := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_pan_verifications' AND COLUMN_NAME = 'wf_review_required');
SET @sqlstmt := IF(@exist > 0, 'ALTER TABLE `tbl_pan_verifications` DROP COLUMN `wf_review_required`', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @exist := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_pan_verifications' AND COLUMN_NAME = 'wf_reviewed_by');
SET @sqlstmt := IF(@exist > 0, 'ALTER TABLE `tbl_pan_verifications` DROP COLUMN `wf_reviewed_by`', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_ekyc_verifications
SET @exist := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_ekyc_verifications' AND COLUMN_NAME = 'wf_admin_message');
SET @sqlstmt := IF(@exist > 0, 'ALTER TABLE `tbl_ekyc_verifications` DROP COLUMN `wf_admin_message`', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @exist := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_ekyc_verifications' AND COLUMN_NAME = 'wf_review_required');
SET @sqlstmt := IF(@exist > 0, 'ALTER TABLE `tbl_ekyc_verifications` DROP COLUMN `wf_review_required`', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @exist := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_ekyc_verifications' AND COLUMN_NAME = 'wf_reviewed_by');
SET @sqlstmt := IF(@exist > 0, 'ALTER TABLE `tbl_ekyc_verifications` DROP COLUMN `wf_reviewed_by`', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_disbursal_bank_details
SET @exist := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_disbursal_bank_details' AND COLUMN_NAME = 'wf_admin_message');
SET @sqlstmt := IF(@exist > 0, 'ALTER TABLE `tbl_disbursal_bank_details` DROP COLUMN `wf_admin_message`', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @exist := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_disbursal_bank_details' AND COLUMN_NAME = 'wf_review_required');
SET @sqlstmt := IF(@exist > 0, 'ALTER TABLE `tbl_disbursal_bank_details` DROP COLUMN `wf_review_required`', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @exist := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_disbursal_bank_details' AND COLUMN_NAME = 'wf_reviewed_by');
SET @sqlstmt := IF(@exist > 0, 'ALTER TABLE `tbl_disbursal_bank_details` DROP COLUMN `wf_reviewed_by`', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_selfie_uploads
SET @exist := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_selfie_uploads' AND COLUMN_NAME = 'wf_admin_message');
SET @sqlstmt := IF(@exist > 0, 'ALTER TABLE `tbl_selfie_uploads` DROP COLUMN `wf_admin_message`', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @exist := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_selfie_uploads' AND COLUMN_NAME = 'wf_review_required');
SET @sqlstmt := IF(@exist > 0, 'ALTER TABLE `tbl_selfie_uploads` DROP COLUMN `wf_review_required`', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @exist := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_selfie_uploads' AND COLUMN_NAME = 'wf_reviewed_by');
SET @sqlstmt := IF(@exist > 0, 'ALTER TABLE `tbl_selfie_uploads` DROP COLUMN `wf_reviewed_by`', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_uan_verifications
SET @exist := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_uan_verifications' AND COLUMN_NAME = 'wf_admin_message');
SET @sqlstmt := IF(@exist > 0, 'ALTER TABLE `tbl_uan_verifications` DROP COLUMN `wf_admin_message`', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @exist := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_uan_verifications' AND COLUMN_NAME = 'wf_review_required');
SET @sqlstmt := IF(@exist > 0, 'ALTER TABLE `tbl_uan_verifications` DROP COLUMN `wf_review_required`', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @exist := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_uan_verifications' AND COLUMN_NAME = 'wf_reviewed_by');
SET @sqlstmt := IF(@exist > 0, 'ALTER TABLE `tbl_uan_verifications` DROP COLUMN `wf_reviewed_by`', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- tbl_professional_verifications
SET @exist := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_professional_verifications' AND COLUMN_NAME = 'wf_admin_message');
SET @sqlstmt := IF(@exist > 0, 'ALTER TABLE `tbl_professional_verifications` DROP COLUMN `wf_admin_message`', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @exist := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_professional_verifications' AND COLUMN_NAME = 'wf_review_required');
SET @sqlstmt := IF(@exist > 0, 'ALTER TABLE `tbl_professional_verifications` DROP COLUMN `wf_review_required`', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @exist := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tbl_professional_verifications' AND COLUMN_NAME = 'wf_reviewed_by');
SET @sqlstmt := IF(@exist > 0, 'ALTER TABLE `tbl_professional_verifications` DROP COLUMN `wf_reviewed_by`', 'SELECT 1');
PREPARE stmt FROM @sqlstmt; EXECUTE stmt; DEALLOCATE PREPARE stmt;
