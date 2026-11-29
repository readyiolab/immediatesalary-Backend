# Staff authenticator and login audit

Run migration `168_staff_2fa_audit.sql` before relying on staff 2FA (`npm run prod:migrate` from `fintech-backend`).

## Environment

- `TOTP_ENCRYPTION_KEY`: AES-256-GCM key material for authenticator secrets. If it is empty, `ENCRYPTION_KEY` is used. Production encrypt fails if both are missing.
- `IP_GEO_LOOKUP_URL`: optional. Put `{ip}` where the address should go. When unset, audit rows store location as unavailable. This is approximate IP location, not GPS.
- Email codes use the existing SMTP settings and only for roles whose policy allows them. Super Admin and Org Admin never receive email as a second factor.
- SMS is not a staff second factor. Customer SMS stays on `TWO_FACTOR_API_KEY`.

## Behavior

Staff password login does not set the admin session cookie when the role policy requires 2FA. The response is an enrollment or login challenge. The normal cookie is set only after a valid authenticator or recovery code.

Privileged role policies (`super_admin`, `org_admin`) cannot be switched to optional. A 14-day grace is seeded so current staff can enroll without being locked out on deploy. During grace they still receive only an enrollment token, not a full session.

Revoked session ids are stored in Redis. The next request with that JWT is rejected even if the access token has not expired.

## Rollback

Drop `tbl_role_2fa_policies`, `tbl_admin_recovery_codes`, `tbl_admin_auth_challenges`, `tbl_auth_audit_events`, and `tbl_admin_sessions`. Drop `totp_last_step` from `tbl_admins` and `tbl_users` if you added it. Do not delete historical loan data. Existing login returns to password-only only after the application code that gates login is also reverted.
