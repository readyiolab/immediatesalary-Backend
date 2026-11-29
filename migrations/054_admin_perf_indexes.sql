-- Migration 054: Admin UI performance (latest eKYC lookup + role status filter)

-- Latest eKYC row per user (getLoanApplicationDetails subquery)
ALTER TABLE tbl_ekyc_verifications
  ADD INDEX idx_ekyc_user_latest (user_id, id);

-- Role dashboard / application list status filters
ALTER TABLE tbl_role_status_access
  ADD INDEX idx_rsa_role_can_view (role_id, can_view, status_code);
