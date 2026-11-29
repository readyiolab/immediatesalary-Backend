-- Migration 027: Add face_match_response and liveness_response columns to tbl_selfie_uploads
-- For storing full Digio API responses from FaceMatch and Liveness Check

ALTER TABLE `tbl_selfie_uploads`
  ADD COLUMN `face_match_response` LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL AFTER `face_match_status`,
  ADD COLUMN `liveness_response` LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL AFTER `liveness_check`;
