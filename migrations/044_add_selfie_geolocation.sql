-- Migration: 044_add_selfie_geolocation
-- Description: Adds latitude and longitude columns to tbl_selfie_uploads to track customer location during selfie capture.

ALTER TABLE `tbl_selfie_uploads` 
ADD COLUMN `latitude` DECIMAL(10, 8) NULL,
ADD COLUMN `longitude` DECIMAL(11, 8) NULL;
