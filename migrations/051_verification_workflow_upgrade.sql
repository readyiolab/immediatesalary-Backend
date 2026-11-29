-- Migration: Verification Workflow Upgrade
-- Date: 2024-05-17
-- Description: Adds standardized workflow columns to all verification tables to support retries, granular corrections, and manual reviews.

-- 1. PAN Verifications
ALTER TABLE `tbl_pan_verifications`
  ADD COLUMN `wf_status` ENUM('NOT_STARTED', 'IN_PROGRESS', 'VERIFIED', 'FAILED', 'ACTION_REQUIRED', 'UNDER_REVIEW', 'RETRY_ALLOWED', 'BLOCKED', 'EXPIRED') DEFAULT 'NOT_STARTED',
  ADD COLUMN `wf_reason_code` VARCHAR(100) DEFAULT NULL,
  ADD COLUMN `wf_customer_message` TEXT DEFAULT NULL,
  ADD COLUMN `wf_admin_message` TEXT DEFAULT NULL,
  ADD COLUMN `wf_retry_count` INT DEFAULT 0,
  ADD COLUMN `wf_max_retry` INT DEFAULT 3,
  ADD COLUMN `wf_editable_fields` JSON DEFAULT NULL,
  ADD COLUMN `wf_verified_at` TIMESTAMP NULL DEFAULT NULL,
  ADD COLUMN `wf_failed_at` TIMESTAMP NULL DEFAULT NULL,
  ADD COLUMN `wf_source` VARCHAR(50) DEFAULT NULL,
  ADD COLUMN `wf_review_required` TINYINT(1) DEFAULT 0,
  ADD COLUMN `wf_reviewed_by` INT UNSIGNED DEFAULT NULL;

-- 2. eKYC Verifications
ALTER TABLE `tbl_ekyc_verifications`
  ADD COLUMN `wf_status` ENUM('NOT_STARTED', 'IN_PROGRESS', 'VERIFIED', 'FAILED', 'ACTION_REQUIRED', 'UNDER_REVIEW', 'RETRY_ALLOWED', 'BLOCKED', 'EXPIRED') DEFAULT 'NOT_STARTED',
  ADD COLUMN `wf_reason_code` VARCHAR(100) DEFAULT NULL,
  ADD COLUMN `wf_customer_message` TEXT DEFAULT NULL,
  ADD COLUMN `wf_admin_message` TEXT DEFAULT NULL,
  ADD COLUMN `wf_retry_count` INT DEFAULT 0,
  ADD COLUMN `wf_max_retry` INT DEFAULT 3,
  ADD COLUMN `wf_editable_fields` JSON DEFAULT NULL,
  ADD COLUMN `wf_verified_at` TIMESTAMP NULL DEFAULT NULL,
  ADD COLUMN `wf_failed_at` TIMESTAMP NULL DEFAULT NULL,
  ADD COLUMN `wf_source` VARCHAR(50) DEFAULT NULL,
  ADD COLUMN `wf_review_required` TINYINT(1) DEFAULT 0,
  ADD COLUMN `wf_reviewed_by` INT UNSIGNED DEFAULT NULL;

-- 3. Disbursal Bank Details (Bank Account Verification)
ALTER TABLE `tbl_disbursal_bank_details`
  ADD COLUMN `wf_status` ENUM('NOT_STARTED', 'IN_PROGRESS', 'VERIFIED', 'FAILED', 'ACTION_REQUIRED', 'UNDER_REVIEW', 'RETRY_ALLOWED', 'BLOCKED', 'EXPIRED') DEFAULT 'NOT_STARTED',
  ADD COLUMN `wf_reason_code` VARCHAR(100) DEFAULT NULL,
  ADD COLUMN `wf_customer_message` TEXT DEFAULT NULL,
  ADD COLUMN `wf_admin_message` TEXT DEFAULT NULL,
  ADD COLUMN `wf_retry_count` INT DEFAULT 0,
  ADD COLUMN `wf_max_retry` INT DEFAULT 3,
  ADD COLUMN `wf_editable_fields` JSON DEFAULT NULL,
  ADD COLUMN `wf_verified_at` TIMESTAMP NULL DEFAULT NULL,
  ADD COLUMN `wf_failed_at` TIMESTAMP NULL DEFAULT NULL,
  ADD COLUMN `wf_source` VARCHAR(50) DEFAULT NULL,
  ADD COLUMN `wf_review_required` TINYINT(1) DEFAULT 0,
  ADD COLUMN `wf_reviewed_by` INT UNSIGNED DEFAULT NULL;

-- 4. Selfie Uploads (Face Match & Liveness)
ALTER TABLE `tbl_selfie_uploads`
  ADD COLUMN `wf_status` ENUM('NOT_STARTED', 'IN_PROGRESS', 'VERIFIED', 'FAILED', 'ACTION_REQUIRED', 'UNDER_REVIEW', 'RETRY_ALLOWED', 'BLOCKED', 'EXPIRED') DEFAULT 'NOT_STARTED',
  ADD COLUMN `wf_reason_code` VARCHAR(100) DEFAULT NULL,
  ADD COLUMN `wf_customer_message` TEXT DEFAULT NULL,
  ADD COLUMN `wf_admin_message` TEXT DEFAULT NULL,
  ADD COLUMN `wf_retry_count` INT DEFAULT 0,
  ADD COLUMN `wf_max_retry` INT DEFAULT 5, -- Selfie might need more retries
  ADD COLUMN `wf_editable_fields` JSON DEFAULT NULL,
  ADD COLUMN `wf_verified_at` TIMESTAMP NULL DEFAULT NULL,
  ADD COLUMN `wf_failed_at` TIMESTAMP NULL DEFAULT NULL,
  ADD COLUMN `wf_source` VARCHAR(50) DEFAULT NULL,
  ADD COLUMN `wf_review_required` TINYINT(1) DEFAULT 0,
  ADD COLUMN `wf_reviewed_by` INT UNSIGNED DEFAULT NULL;

-- 5. UAN Verifications (Employment)
ALTER TABLE `tbl_uan_verifications`
  ADD COLUMN `wf_status` ENUM('NOT_STARTED', 'IN_PROGRESS', 'VERIFIED', 'FAILED', 'ACTION_REQUIRED', 'UNDER_REVIEW', 'RETRY_ALLOWED', 'BLOCKED', 'EXPIRED') DEFAULT 'NOT_STARTED',
  ADD COLUMN `wf_reason_code` VARCHAR(100) DEFAULT NULL,
  ADD COLUMN `wf_customer_message` TEXT DEFAULT NULL,
  ADD COLUMN `wf_admin_message` TEXT DEFAULT NULL,
  ADD COLUMN `wf_retry_count` INT DEFAULT 0,
  ADD COLUMN `wf_max_retry` INT DEFAULT 3,
  ADD COLUMN `wf_editable_fields` JSON DEFAULT NULL,
  ADD COLUMN `wf_verified_at` TIMESTAMP NULL DEFAULT NULL,
  ADD COLUMN `wf_failed_at` TIMESTAMP NULL DEFAULT NULL,
  ADD COLUMN `wf_source` VARCHAR(50) DEFAULT NULL,
  ADD COLUMN `wf_review_required` TINYINT(1) DEFAULT 0,
  ADD COLUMN `wf_reviewed_by` INT UNSIGNED DEFAULT NULL;

-- 6. Professional Verifications
ALTER TABLE `tbl_professional_verifications`
  ADD COLUMN `wf_status` ENUM('NOT_STARTED', 'IN_PROGRESS', 'VERIFIED', 'FAILED', 'ACTION_REQUIRED', 'UNDER_REVIEW', 'RETRY_ALLOWED', 'BLOCKED', 'EXPIRED') DEFAULT 'NOT_STARTED',
  ADD COLUMN `wf_reason_code` VARCHAR(100) DEFAULT NULL,
  ADD COLUMN `wf_customer_message` TEXT DEFAULT NULL,
  ADD COLUMN `wf_admin_message` TEXT DEFAULT NULL,
  ADD COLUMN `wf_retry_count` INT DEFAULT 0,
  ADD COLUMN `wf_max_retry` INT DEFAULT 3,
  ADD COLUMN `wf_editable_fields` JSON DEFAULT NULL,
  ADD COLUMN `wf_verified_at` TIMESTAMP NULL DEFAULT NULL,
  ADD COLUMN `wf_failed_at` TIMESTAMP NULL DEFAULT NULL,
  ADD COLUMN `wf_source` VARCHAR(50) DEFAULT NULL,
  ADD COLUMN `wf_review_required` TINYINT(1) DEFAULT 0,
  ADD COLUMN `wf_reviewed_by` INT UNSIGNED DEFAULT NULL;
