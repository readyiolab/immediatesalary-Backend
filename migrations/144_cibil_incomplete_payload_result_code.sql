-- Migration 144: incomplete Digitap CRIF payloads were stored with provider_result_code = 101,
-- so they were reused as valid reports (no score, "already fetched"). Clear the code so the
-- next credit check pulls a usable report.
UPDATE `tbl_cibil_reports`
SET `provider_result_code` = NULL
WHERE `verification_status` = 'incomplete_payload'
  AND `provider_result_code` = 101;
