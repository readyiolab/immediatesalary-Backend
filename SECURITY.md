# Security Policy — Immediate Salary Backend

## Supported versions

| Branch / deployment | Security updates |
|---------------------|------------------|
| Production (`main` → EC2) | Yes |
| Local / feature branches | Best effort |

See [docs/security/TECHNOLOGY_INVENTORY.md](docs/security/TECHNOLOGY_INVENTORY.md) for monitored stack versions (Node 20+, Express, React, etc.).

## Reporting a vulnerability

**Do not** open a public GitHub issue for sensitive findings.

Email: **security@lendigomicrocare.com** (or the address Compliance publishes) with:

- Description and impact
- Steps to reproduce (PoC preferred)
- Affected URL / endpoint / version (commit SHA if known)
- Your contact for follow-up

### What to expect

| Step | Target |
|------|--------|
| Acknowledgement | 2 business days |
| Initial severity assessment | 5 business days |
| Fix or mitigation plan for Critical/High | Per [VA_PT_SCHEDULE.md](docs/security/VA_PT_SCHEDULE.md) SLAs |
| Coordinated disclosure | After fix is deployed, unless agreed otherwise |

Good-faith research that does not exfiltrate customer data, degrade service, or attempt fraud is welcomed. Social engineering of staff or payment fraud testing requires written authorization.

## Incident response

Internal staff: follow [docs/security/IR_FIRST_15_MINUTES.md](docs/security/IR_FIRST_15_MINUTES.md) and [docs/security/INCIDENT_RESPONSE_POLICY.md](docs/security/INCIDENT_RESPONSE_POLICY.md).

## Gap matrix & controls program

Leadership sign-off matrix: [docs/security/GAP_MATRIX_SIGNOFF.md](docs/security/GAP_MATRIX_SIGNOFF.md).
