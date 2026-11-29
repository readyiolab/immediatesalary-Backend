-- Migration: Add Magic Token Columns to Selfie Uploads
-- Date: 2026-05-20
-- Description: Adds magic_token and magic_token_expires_at to tbl_selfie_uploads to support passwordless, one-time mobile camera retakes.

ALTER TABLE `tbl_selfie_uploads`
  ADD COLUMN `magic_token` VARCHAR(255) DEFAULT NULL,
  ADD COLUMN `magic_token_expires_at` DATETIME DEFAULT NULL,
  ADD INDEX `idx_selfie_magic_token` (`magic_token`);
