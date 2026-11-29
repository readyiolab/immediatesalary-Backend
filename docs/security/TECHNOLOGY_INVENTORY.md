# Technology Inventory (Item 9)

**Owner:** Engineering  
**Update when:** major version bumps, new vendors, or quarterly review  
**Related:** Dependabot + `npm run audit:ci`

This is the living list of critical languages, frameworks, libraries, and platforms Immediate Salary must monitor for CVEs.

---

## Runtimes & languages

| Component | Version / constraint | Where | Owner |
|-----------|----------------------|-------|-------|
| Node.js | **20.x LTS** (prod); `engines.node >=20` in Backend `package.json` | EC2 / CI | Eng |
| JavaScript | ES2020+ | Backend + Frontend | Eng |
| TypeScript | ~5.x (Frontend-website) | Marketing site | Eng |
| SQL | MySQL 8.x (RDS) | Amazon RDS | Infra |

## Application frameworks

| Component | Declared version | Package | Owner |
|-----------|------------------|---------|-------|
| Express | ^4.18.2 | Software Backend | Eng |
| React | ^19.2.0 | Software Frontend | Eng |
| Vite | ^7.2.4 | Software Frontend | Eng |
| Jest | (devDependency) | Software Backend | Eng |

## Security-relevant libraries (Backend)

| Library | Role | Monitor |
|---------|------|---------|
| helmet | HTTP headers / CSP | Yes |
| cors | Origin allowlist | Yes |
| jsonwebtoken | Staff/customer JWT | Yes |
| express-rate-limit / Redis limiter | Abuse throttle | Yes |
| mysql2 | DB driver + TLS | Yes |
| aws-sdk | S3 | Yes |
| cookie-parser | Auth cookies | Yes |
| express-xss-sanitizer | Input sanitize | Yes |
| zod / express-validator | Validation | Yes |

## Platforms & infrastructure

| Platform | Use | Owner |
|----------|-----|-------|
| Amazon EC2 (Linux) | API / PM2 | Infra |
| nginx | TLS reverse proxy | Infra |
| Amazon RDS MySQL | Primary DB | Infra |
| AWS S3 | Documents / KYC media | Infra |
| Redis / Upstash | Sessions, rate limit, cache | Infra |
| PM2 | Process manager | Eng |
| GitHub Actions | Deploy + security audit | Eng |
| Puppeteer / Chrome | PDF generation | Eng |

## Third-party business integrations (monitor advisories + vendor notices)

| Vendor | Use |
|--------|-----|
| Digitap | DigiLocker, penny, eSign, AA/CRIF |
| Easebuzz | eNACH / payments |
| SMTP / SMS / WhatsApp providers | OTP & notices |

## Continuous monitoring

1. **Dependabot** — weekly npm PRs (Backend + Frontend).  
2. **CI** — `security-audit.yml` fails on high/critical production advisories.  
3. **Human** — Eng reviews GitHub Advisory / vendor bulletins within SLA in [VA_PT_SCHEDULE.md](./VA_PT_SCHEDULE.md).

## Last reviewed

| Date | By | Notes |
|------|----|-------|
| 2026-03-14 | Engineering | Initial inventory for Item 9 |

## Residual risk / remediation status (Dependabot)

| Package | Status | Notes |
|---------|--------|-------|
| multer | **2.x on main** | Clears GitHub HIGH DoS alerts for 1.4.5-lts |
| sanitize-html (via express-xss-sanitizer) | **override ^2.18.2** | Clears ApostropheCMS / sanitize-html XSS alerts |
| uuid (via aws-sdk) | **override ^11.1.1** | Clears nested uuid buffer-bounds alert |
| minimatch (via archiver / nodemon) | **override ^11.0.1** | Clears globparts DoS alert |
| xlsx (SheetJS) | **Residual HIGH** | No npm fix; CI allowlists GHSA-4r6h / GHSA-5pgg until ExcelJS migration |
| aws-sdk v2 | **Residual LOW** | Region-param advisory; migrate to AWS SDK v3 when practical |
| deepmerge (via jest only) | **Dev-only / disputed** | No patched release; CVE rejected by VulnCheck; dismiss as inaccurate or risk accepted |
| express 5 / helmet 8 / ioredis 6 / twilio 6 / jest 30 | **Deferred majors** | Dependabot ignores majors; upgrade deliberately |

Close obsolete Dependabot PRs: `pwsh scripts/close-stale-dependabot-prs.ps1` (requires `gh auth login`).

