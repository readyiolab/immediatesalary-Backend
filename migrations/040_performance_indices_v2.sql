-- Migration: Add Missing Performance Indexes (Part 2)
-- Optimizes application detail fetching by adding indexes to foreign keys.

-- 1. Progress Tracking
ALTER TABLE `tbl_application_steps` ADD INDEX `idx_steps_loan_app_id` (`loan_application_id`);

-- 2. Document Collections
ALTER TABLE `tbl_residence_proofs` ADD INDEX `idx_rp_loan_app_id` (`loan_application_id`);
ALTER TABLE `tbl_reference_details` ADD INDEX `idx_ref_loan_app_id` (`loan_application_id`);
ALTER TABLE `tbl_bank_statements` ADD INDEX `idx_bs_loan_app_id` (`loan_application_id`);
ALTER TABLE `tbl_salary_slips` ADD INDEX `idx_ss_loan_app_id` (`loan_application_id`);
ALTER TABLE `tbl_esign_documents` ADD INDEX `idx_esign_loan_app_id` (`loan_application_id`);
ALTER TABLE `tbl_video_declarations` ADD INDEX `idx_vd_loan_app_id_opt` (`loan_application_id`);

-- 3. Verification & Mandate
ALTER TABLE `tbl_pan_verifications` ADD INDEX `idx_pan_user_id` (`user_id`);
ALTER TABLE `tbl_mandate_registrations` ADD INDEX `idx_mandate_loan_app_id` (`loan_application_id`);

-- 4. User Profile Filters
ALTER TABLE `tbl_user_profiles` ADD INDEX `idx_up_eligibility` (`eligibility_status`);
