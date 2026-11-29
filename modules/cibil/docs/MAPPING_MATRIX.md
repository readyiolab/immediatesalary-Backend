# CIBIL TUDF ↔ LOS Mapping Matrix

Gender (org rule): Female → `01`, Male → `02`.

| Segment | Field | Sample | LOS Source | Transform |
|--------:|-------|--------|------------|-----------|
| PN | Consumer Name | MANJU SURESH KRIPLANI | `tbl_user_profiles.full_name` | Uppercase, strip HTML/`\|` |
| PN | Date of Birth | 19071985 | `tbl_user_profiles.dob` | DDMMYYYY |
| PN | Gender | 01 | `tbl_user_profiles.gender` | female→01, male→02 |
| ID | Income Tax ID (PAN) | APWPK3296H | `pancard` / `tbl_pan_verifications` | Uppercase, PAN regex |
| ID | Passport / Voter / DL / Ration / UID | — | Not stored as numbers | Empty (keep position) |
| ID | Universal ID | — | Optional `customer_code` digits | Configurable; default empty |
| PT | Mobile | 9987191284 | `tbl_users.mobile` / profile mobile | Digits only |
| PT | Residence / Office | — | Absent | Empty |
| EC | Email ID 1 | …@gmail.com | `personal_email` / `users.email` | Lower trim |
| PA | Address Line 1 | free text | `current_address` then `address` | Strip `<br>`, no PIN parse |
| PA | State Code 1 | 13 (MH) | `state` name → mapping | Configurable table |
| PA | PIN Code 1 | 400079 | `pincode` | 6-digit |
| PA | Address Category | 01 | Default permanent | Mapping |
| TL | Account No | LAN###### | `loan_account_number` | As issued |
| TL | Account Type | 05 | product_code → mapping | SALARY_ADVANCE→05 |
| TL | Ownership | 1 | Default individual | Mapping |
| TL | Date Opened | DDMMYYYY | `disbursed_at` | DDMMYYYY |
| TL | Date Last Payment | DDMMYYYY | MAX paid repayment | DDMMYYYY |
| TL | Date Closed | DDMMYYYY | `closed_at` | DDMMYYYY |
| TL | Date Reported | cycle date | Reporting cycle | DDMMYYYY |
| TL | High Credit | amount | `approved_amount` else principal | Integer |
| TL | Current Balance | amount | Outstanding from repayments | Integer |
| TL | Amt Overdue / DPD | 0 | Unpaid past-due EMIs | Compute |
| TL | Occupation / Income | 01 / 70000 | employment_type / net_monthly_income | Mapping |

Official TUDF field lengths/positions: load from `modules/cibil/spec/` when supplied. Do not invent.
