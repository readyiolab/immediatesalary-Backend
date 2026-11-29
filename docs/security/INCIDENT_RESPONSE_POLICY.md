# Incident Response Policy — Immediate Salary LOS

**Version:** 1.0  
**Effective:** 2026-03-14  
**Owner:** Compliance + CTO  
**Training:** See [IR_TRAINING_AND_TABLETOP.md](./IR_TRAINING_AND_TABLETOP.md)  
**Wallet card:** [IR_FIRST_15_MINUTES.md](./IR_FIRST_15_MINUTES.md)

---

## 1. Purpose

Define how Immediate Salary detects, contains, eradicates, recovers from, and learns from cybersecurity and serious operational security incidents affecting the LOS, customer data, disbursement integrity, or staff access.

## 2. Scope

Applies to all employees, contractors, admins, and vendors with access to Immediate Salary systems (API, admin SPA, AWS, Digitap, payment rails, email/SMS).

## 3. Definitions

| Term | Meaning |
|------|---------|
| **Incident** | Suspected or confirmed compromise, unauthorized access, data exposure, ransomware, fraudulently instructed disbursement, or material service abuse |
| **Severity Sev-1** | Active breach, ransomware, funds leaving incorrectly, mass PII exposure |
| **Severity Sev-2** | Confirmed unauthorized admin access contained; limited data exposure |
| **Severity Sev-3** | Suspicious activity, failed intrusion, phishing without credential use |
| **IR Lead** | On-call engineering lead or CTO designate for the incident |

## 4. Roles — whom to inform

| Role | Responsibility | Contact (fill & keep current) |
|------|----------------|-------------------------------|
| IR Lead / CTO | Command, technical decisions | _________________ |
| DevOps / Infra | Contain hosts, rotate secrets, SG/WAF | _________________ |
| Compliance | Regulatory / customer notification assessment | _________________ |
| Legal | Privilege, regulator, insurer notices | _________________ |
| Finance | Cyber/crime insurer claim clock | _________________ |
| Operations lead | Freeze punches / disbursal sheet if funds risk | _________________ |
| Digitap / Easebuzz TAM | Vendor-side revoke if needed | _________________ |

Update contacts in Slack `#security-incidents` topic and GRC. Do not rely on memory.

## 5. Lifecycle (step-by-step)

### 5.1 Detect

Sources: XDR alerts, GuardDuty, WAF, staff report, customer complaint, fraud engine HIGH holds spike, unusual admin login audit, S3 access anomalies.

Any staff member who notices something wrong: follow **first 15 minutes** runbook immediately — do not wait for a meeting.

### 5.2 Triage (≤ 30 minutes for Sev-1/2)

1. IR Lead opens incident channel (`#inc-YYYYMMDD-shortname`).
2. Assign severity.
3. Decide: **contain now** vs investigate more (default contain for Sev-1).

### 5.3 Contain

- Revoke staff sessions (admin Security UI / Redis session revoke).
- Rotate JWT secrets, DB passwords, AWS keys if credential exposure suspected.
- Disable compromised admin accounts; force 2FA re-enrollment.
- Block attacker IPs via WAF + `tbl_blocked_identifiers` admin API.
- Freeze disbursal punches if bank-change / social-engineering suspected (Operations).
- Isolate host via XDR quarantine if malware confirmed.

### 5.4 Eradicate

- Remove malware / backdoors; patch CVE; rotate all touched secrets.
- Invalidate S3 presign abuse paths; verify bucket public access block.
- Re-image host if integrity uncertain.

### 5.5 Recover

- Restore from known-good backups; verify checksums.
- Gradual traffic restore; heightened monitoring 72 hours.
- Confirm customer journeys and payment webhooks healthy.

### 5.6 Lessons learned (≤ 10 business days)

- Blameless post-mortem; update this policy and runbooks.
- File cyber and/or crime claim documentation if applicable ([INSURANCE_CHECKLIST.md](./INSURANCE_CHECKLIST.md)).

## 6. Notification

| Audience | When | Who decides |
|----------|------|-------------|
| Internal leadership | Sev-1/2 immediately | IR Lead |
| Cyber insurer | Per policy (often ≤ 72h) | Finance + Legal |
| Crime insurer | Social engineering / FTF | Finance + Legal |
| Affected customers | Legal/Compliance trigger | Compliance |
| Regulators (as applicable to lending entity) | Per counsel | Legal + Compliance |
| Vendors (Digitap, hosting) | If their systems implicated | IR Lead |

## 7. Evidence handling

Preserve logs (CloudTrail, nginx, app, auth audit, fraud assessments). Do not wipe disks before forensics guidance. Screenshot admin panels used during response.

## 8. Policy violations

Failure to report a known incident promptly is a disciplinary matter. Good-faith early reports are encouraged.

## 9. Related documents

- [IR_FIRST_15_MINUTES.md](./IR_FIRST_15_MINUTES.md)
- [IR_TRAINING_AND_TABLETOP.md](./IR_TRAINING_AND_TABLETOP.md)
- [SECURITY.md](../../SECURITY.md) (vulnerability disclosure)
- Staff 2FA: `docs/STAFF_2FA.md`
