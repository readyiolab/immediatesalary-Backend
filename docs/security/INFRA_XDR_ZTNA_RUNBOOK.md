# Infra Runbook — XDR, MDM, ZTNA, Firewall, Cloud Security (Items 7–8)

**Owner:** IT / Infrastructure  
**Related app controls:** `ADMIN_IP_ALLOWLIST`, nginx admin snippet, staff 2FA  

This runbook turns checklist Items 7–8 into deployable steps. Complete and tick boxes; attach screenshots/console exports to GRC.

---

## 1. XDR / EDR (required)

### Prod hosts (EC2 / jump boxes)

- [ ] Choose vendor (e.g. CrowdStrike, Microsoft Defender for Endpoint, SentinelOne)
- [ ] Install agent on all production Linux hosts running Node/PM2/nginx
- [ ] Enable tamper protection + auto-update
- [ ] Wire alerts to on-call (email/Slack/PagerDuty) — see IR policy contacts
- [ ] Document retention and who can quarantine hosts

### Staff endpoints

- [ ] Same XDR family on Windows/macOS used for admin LOS access
- [ ] Block admin login from unmanaged devices (pair with MDM + ZTNA)

---

## 2. UEM / MDM (required)

- [ ] Enroll company laptops/phones (Intune, Jamf, or equivalent)
- [ ] Enforce disk encryption, screen lock, OS patching
- [ ] Conditionally allow admin SPA only from compliant devices (ZTNA policy)
- [ ] Remote wipe process documented for lost devices

---

## 3. Zero Trust Network Access (required for admin)

Admin UI + `/api/v1/admin` must not be world-open beyond auth cookies.

### Recommended path (pick one and document)

**A. Cloudflare Access / AWS Verified Access / similar ZTNA**

- [ ] Protect admin hostname (e.g. `admin.loan…`) and API admin path
- [ ] IdP SSO + device posture
- [ ] Break-glass emergency bypass with dual control

**B. VPN / Tailscale / AWS Client VPN**

- [ ] Staff must be on VPN before admin DNS resolves or nginx allows
- [ ] Split tunnel only for admin + API

### App + nginx defense in depth

- [ ] Set `ADMIN_IP_ALLOWLIST` on API hosts (CIDRs of office/VPN/ZTNA egress) — see `.env.example`
- [ ] Apply [nginx-admin-allowlist.conf](../nginx-admin-allowlist.conf) on the edge
- [ ] Confirm customer APIs remain public; only admin is locked

---

## 4. Firewall / WAF

- [ ] Host firewall (ufw/firewalld) or SG: only 80/443 from internet; SSH from bastion/SSM only
- [ ] Enable WAF (Cloudflare WAF or AWS WAF on ALB) with OWASP core ruleset
- [ ] Rate-limit / bot score for `/api/v1/auth` and public KYC webhooks (signature still required)
- [ ] Do **not** leave `/api/v1/admin` exempt from all edge protections once ZTNA is live

---

## 5. Cloud security (AWS)

- [ ] **CloudTrail** multi-region trail → encrypted S3 log bucket (immutable/Object Lock preferred)
- [ ] **GuardDuty** enabled; findings → SNS/Slack
- [ ] **Security Hub** (CIS AWS Foundations) — triage Critical/High weekly
- [ ] S3 Block Public Access account-level ON; confirm Immediate Salary bucket policy
- [ ] RDS in private subnets; SG allows only app SG; SSL required (`DB_SSL=true`)
- [ ] IAM: no long-lived keys on EC2 where instance role works; rotate remaining keys 90 days
- [ ] Secrets: prefer SSM Parameter Store / Secrets Manager over plaintext `.env` on disk long-term

### Security group checklist

| Resource | Inbound | Outbound |
|----------|---------|----------|
| App EC2 | 443 from WAF/Cloudflare; 22 from bastion/SSM only | HTTPS to AWS APIs, Digitap, SMTP |
| RDS | 3306 from app SG only | Minimal |
| Redis | App SG only / Upstash TLS | — |

---

## 6. Verification

- [ ] External probe: admin URL returns Access denied / ZTNA login from non-corporate IP
- [ ] Customer journey still works from public internet
- [ ] GuardDuty generates a test finding and alert fires
- [ ] XDR console shows all prod hosts Online

**Completed by:** _____________ **Date:** _________  
**Evidence folder:** `GRC/Infra/Item7-8/`
