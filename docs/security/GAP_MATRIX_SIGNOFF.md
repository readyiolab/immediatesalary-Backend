# Security Controls Gap Matrix — Leadership Sign-off

**Checklist items:** 7 (security tools), 8 (perimeter), 9 (VA/patch), 11 (IR), 12 (cyber insurance), 13 (crime insurance)  
**Product:** Immediate Salary LOS (Digitap)  
**Document owner:** Compliance / CTO  
**Review cadence:** Quarterly  

This matrix is the SSOT for gap ownership. Sign below after reviewing evidence and assigning owners.

---

## Gap matrix

| # | Control | Status | In-repo evidence | Primary owner | Target date | Sign-off |
|---|---------|--------|------------------|---------------|-------------|----------|
| 7a | XDR / EDR on prod + staff endpoints | Gap → Deploy | [INFRA_XDR_ZTNA_RUNBOOK.md](./INFRA_XDR_ZTNA_RUNBOOK.md) | IT / Security | ________ | ☐ |
| 7b | UEM / MDM for company devices | Gap → Deploy | Same runbook | IT | ________ | ☐ |
| 7c | ZTNA for admin SPA + `/api/v1/admin` | Gap → Deploy | Runbook + nginx snippet | Infra | ________ | ☐ |
| 7d | Firewall / WAF | Partial | nginx docs; enable Cloudflare/AWS WAF | Infra | ________ | ☐ |
| 7e | Cloud security (GuardDuty, CloudTrail, Security Hub) | Partial → Enable | Runbook § AWS | Infra / Cloud | ________ | ☐ |
| 8 | Network perimeter isolation | Gap → Harden | Runbook § SG/VPC; `ADMIN_IP_ALLOWLIST` | Infra + Eng | ________ | ☐ |
| 9a | Technology inventory | Done (living doc) | [TECHNOLOGY_INVENTORY.md](./TECHNOLOGY_INVENTORY.md) | Eng | — | ☐ |
| 9b | Continuous CVE monitoring (Dependabot + audit CI) | Done (pipeline) | `.github/dependabot.yml`, `security-audit.yml` | Eng | — | ☐ |
| 9c | External VA / PT schedule | Process defined | [VA_PT_SCHEDULE.md](./VA_PT_SCHEDULE.md) | Security + Eng | ________ | ☐ |
| 11 | Incident response + training | Done (policy) | [INCIDENT_RESPONSE_POLICY.md](./INCIDENT_RESPONSE_POLICY.md), [IR_FIRST_15_MINUTES.md](./IR_FIRST_15_MINUTES.md), [IR_TRAINING_AND_TABLETOP.md](./IR_TRAINING_AND_TABLETOP.md) | Compliance + Eng | ________ | ☐ |
| 12 | Cyber insurance | Business | [INSURANCE_CHECKLIST.md](./INSURANCE_CHECKLIST.md) | Finance / Leadership | ________ | ☐ |
| 13 | Crime insurance (social engineering / FTF) | Business | Same checklist | Finance / Leadership | ________ | ☐ |

**Status legend:** Gap = not evidenced; Partial = app/cloud hygiene only; Done = artifact or automation in repo; Business = requires broker/policy bind outside engineering.

---

## What engineering already covers (do not treat as Item 7/8 complete)

- Helmet, CSP, CORS allowlist, CSRF Origin gate (`index.js`)
- Redis/memory rate limits; staff 2FA; JWT httpOnly cookies
- RDS SSL + CA; S3 versioning/SSE helpers
- Fraud detection engine; blocked-identifier API; optional admin IP allowlist

---

## Sign-off block

| Role | Name | Date | Signature / email |
|------|------|------|-------------------|
| CTO / Head of Engineering | | | |
| Compliance / Risk | | | |
| Finance (insurance) | | | |
| IT / Infrastructure | | | |

**Attestation:** I have reviewed this matrix, assigned owners, and accept residual risk for open ☐ items until their target dates.

File signed copies under GRC (not necessarily in git). Keep this markdown updated when status changes.
