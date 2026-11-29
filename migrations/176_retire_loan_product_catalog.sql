-- =============================================================================
-- 176_retire_loan_product_catalog.sql
-- =============================================================================
-- Loan Products catalog retired. Terms SSOT = CAM + config/loanTermsDefaults.js
-- (inert product_id = 1 on applications for history only).
--
-- Application code no longer JOINs or SELECTs these tables.
-- Deploy app first, then run this DROP.
-- =============================================================================

DROP TABLE IF EXISTS `tbl_fee_structures`;
DROP TABLE IF EXISTS `tbl_loan_products`;
