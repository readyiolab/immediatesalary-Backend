-- Credit Manager self-recorded call audio (MP3/M4A/WAV) stored against the call log

ALTER TABLE `tbl_call_logs`
  ADD COLUMN `recording_url` VARCHAR(512) DEFAULT NULL AFTER `remarks`,
  ADD COLUMN `recording_key` VARCHAR(512) DEFAULT NULL AFTER `recording_url`;
