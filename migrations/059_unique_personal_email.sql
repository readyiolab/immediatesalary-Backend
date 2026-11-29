-- One personal email per customer profile (NULL allowed for multiple rows).
-- Clears duplicate emails before adding the constraint (keeps lowest user_id per address).

UPDATE tbl_user_profiles p
INNER JOIN (
  SELECT LOWER(TRIM(personal_email)) AS email_key, MIN(user_id) AS keep_user_id
  FROM tbl_user_profiles
  WHERE personal_email IS NOT NULL AND TRIM(personal_email) != ''
  GROUP BY LOWER(TRIM(personal_email))
  HAVING COUNT(*) > 1
) d ON LOWER(TRIM(p.personal_email)) = d.email_key AND p.user_id != d.keep_user_id
SET p.personal_email = NULL, p.personal_email_verified = 0;

-- Drop index if re-running migration in dev
SET @idx_exists = (
  SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE()
    AND table_name = 'tbl_user_profiles'
    AND index_name = 'uk_personal_email'
);

SET @sql_drop = IF(@idx_exists > 0, 'ALTER TABLE tbl_user_profiles DROP INDEX uk_personal_email', 'SELECT 1');
PREPARE stmt_drop FROM @sql_drop;
EXECUTE stmt_drop;
DEALLOCATE PREPARE stmt_drop;

ALTER TABLE tbl_user_profiles
  ADD UNIQUE KEY uk_personal_email (personal_email);
