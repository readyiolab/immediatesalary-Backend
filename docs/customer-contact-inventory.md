# Customer contact & address inventory (ops reference)

| Field | Canonical storage | Notes |
|-------|-------------------|--------|
| Primary mobile | `tbl_users.mobile` (+ profile copy) | Login identity; unique `uk_mobile` |
| Alternate mobile | `tbl_user_profiles.alternate_mobile` | CM editable; never overwrites primary |
| Admin mobile | `tbl_admins.mobile` | Staff only — never mix with customer |
| Login email | `tbl_users.email` / `email_normalized` | Unique indexes |
| Personal email | `tbl_user_profiles.personal_email` / `personal_email_normalized` | Unique; cross-checked vs users+admins |
| Permanent address | KYC `aadhaar_address` (display) / `profiles.address` | Do not overwrite with current/office |
| Current address | `tbl_user_profiles.current_address` | CM add/edit/clear |
| Office address | `tbl_user_profiles.office_address` | Migration `109_office_address.sql` |
| Documents / bank stmts / KYC / refs | `user_id` + `loan_application_id` | Stay linked to customer application |

Duplicate email writes must call `assertPersonalEmailAvailableForUser` and return a clear error.
