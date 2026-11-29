-- 148: eligibility re-save used to reset tbl_user_profiles.pancard_verified to 0 even after
-- DigiLocker / staff verified the PAN. Restore the flag where the latest PAN record is valid
-- for the same PAN number.

UPDATE `tbl_user_profiles` up
INNER JOIN (
  SELECT user_id, MAX(id) AS id
  FROM `tbl_pan_verifications`
  GROUP BY user_id
) latest ON latest.user_id = up.user_id
INNER JOIN `tbl_pan_verifications` pv ON pv.id = latest.id
SET up.pancard_verified = 1
WHERE (up.pancard_verified IS NULL OR up.pancard_verified <> 1)
  AND LOWER(pv.status) = 'valid'
  AND up.pancard IS NOT NULL
  AND UPPER(pv.pan_number) COLLATE utf8mb4_unicode_ci = UPPER(up.pancard) COLLATE utf8mb4_unicode_ci;
