# Vulnerability Assessment & Penetration Test Schedule (Item 9)

**Owner:** Security (external firm) + Engineering  
**Patch SLAs**

| Severity | Patch / mitigate SLA |
|----------|----------------------|
| Critical | 7 calendar days |
| High | 14 calendar days |
| Medium | 45 calendar days |
| Low | Next quarterly window |

---

## Continuous (automated)

- [x] Dependabot enabled (Backend + Frontend)
- [x] GitHub Actions `security-audit.yml` on PR/push to `main`
- [ ] Eng on-call triages Dependabot PRs within 5 business days

## Quarterly external VA

| Quarter | Window | Scope | Vendor | Report filed |
|---------|--------|-------|--------|--------------|
| Q1 | | External web (customer + admin) + API | | ☐ |
| Q2 | | Same + authenticated admin flows | | ☐ |
| Q3 | | Same | | ☐ |
| Q4 | | Same + optional cloud config review | | ☐ |

Scope always includes: auth, IDOR, upload/S3, admin RBAC, payment/webhook signature bypass attempts (authorized testing only).

## Annual penetration test

- [ ] Full PT with written report and retest of Critical/High
- [ ] Leadership review of residual risk
- [ ] Update IR tabletops with PT findings

## Finding register (template)

| ID | Found | Severity | Component | Owner | Due | Status |
|----|-------|----------|-----------|-------|-----|--------|
| VA-001 | | | | | | Open |

Store full reports under `GRC/Security/VA-PT/` (not in public git if they contain exploit detail).
