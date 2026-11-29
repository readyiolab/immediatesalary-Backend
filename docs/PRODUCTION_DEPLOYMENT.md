# Production deployment guide

This document explains how to deploy **Lendigo MicroCare** to production safely.

Production / RDS (dangerous)
Blocked by default. Only if you really want to erase all customers/loans:
<!-- ALLOW_DB_REBUILD=true npm run db:rebuild -->
---

## Dev vs production (important)

| Command | Environment | What it does |
|---------|-------------|--------------|
| `npm run db:rebuild` | **Local / dev only** | **Drops entire database**, imports base SQL, runs all migrations, seeds data, BRE, schema heal |
| `npm run prod:deploy` | **Production / staging** | Runs **only new** SQL migrations + BRE deploy (keeps existing data) |
| `npm run migrate` | Production-safe | Same as incremental migrations + BRE (alias used in CI) |

**Never run `db:rebuild` on production.** It deletes all customer and loan data.

**Related ops docs:** [DISBURSAL_SHEET_WORKFLOW.md](./DISBURSAL_SHEET_WORKFLOW.md) · [EASEBUZZ_AUTOCOLLECT_INTEGRATION.md](./EASEBUZZ_AUTOCOLLECT_INTEGRATION.md) · [DIGITAP_INTEGRATION.md](./DIGITAP_INTEGRATION.md)

---

## Fresh production server (empty DB)

Use this path when deploying to a **new** server with an **empty** MySQL database so the environment starts clean.

### Prerequisites

- Node.js 20+
- PM2 (`npm i -g pm2`)
- nginx (+ TLS certificates for `api.*` and `loan.*`)
- MySQL 8 / Amazon RDS (empty schema `beforesalary` — no tables yet)
- Redis (Upstash or managed Redis) for cache / rate limits
- AWS S3 bucket for KYC / documents
- DigiTap **production** credentials (`https://svc.digitap.ai`)

### 1. Clone and install

```bash
git clone <your-github-repo-url> LendigoMicroCare
cd LendigoMicroCare/fintech-backend
npm ci
# RDS only — download CA once if certs/ is missing:
npm run rds:ca-bundle
```

### 2. Environment file

```bash
cp .env.example .env
nano .env   # fill production secrets
```

Critical variables (see `.env.example` for the full list):

| Area | Variables |
|------|-----------|
| Runtime | `NODE_ENV=production`, `PORT=5000` |
| URLs | `FRONTEND_URL=https://loan.lendigomicrocare.com`, `API_PUBLIC_URL=https://api.lendigomicrocare.com`, `COOKIE_DOMAIN=.lendigomicrocare.com` |
| DB | `DB_HOST`, `DB_USER`, `DB_PASS`, `DB_NAME=beforesalary`, `DB_SSL=true`, `DB_SSL_CA` |
| Secrets | `JWT_SECRET`, `JWT_REFRESH_SECRET`, `PAYLOAD_ENCRYPTION_KEY`, `ENCRYPTION_KEY`, `HMAC_SECRET`, `TWO_FACTOR_API_KEY` |
| AWS | `AWS_ACCESS_KEY`, `AWS_SECRET_KEY`, `AWS_BUCKET`, `AWS_REGION` |
| Redis | `REDIS_HOST`, `REDIS_PORT`, `REDIS_PASSWORD` |
| DigiTap | `DIGITAP_BASE_URL=https://svc.digitap.ai`, CRIF client id/secret, OTP field. Bank Data LIVE stays **false** until Digitap sends production AA keys. Webhook: `https://api.lendigomicrocare.com/api/v1/credit-decision/aa/webhook` |
| BRE | `BRE_MOCK_CIBIL=false` |

Digitap production URLs (register the webhook with Digitap when Bank Data keys arrive):

```env
DIGITAP_BASE_URL=https://svc.digitap.ai
AA_MOCK_MODE=false
DIGITAP_BANK_DATA_LIVE_ENABLED=false
DIGITAP_CALLBACK_URL=https://api.lendigomicrocare.com/api/v1/credit-decision/aa/webhook
DIGITAP_RETURN_URL=https://loan.lendigomicrocare.com/admin/applications
BRE_MOCK_CIBIL=false
```

Until Bank Data keys arrive, credit check uses CRIF only and skips hosted AA. Go-live steps: [DIGITAP_INTEGRATION.md](./DIGITAP_INTEGRATION.md#production-aa-go-live-keys-expected-in-a-few-days).

> DigiO (KYC/eSign) remains on sandbox (`https://ext.digio.in:444`) until flipped separately.

### 3. Database — migrate + seed + BRE (empty DB only)

```bash
# Creates schema from base SQL (if empty) + applies all migrations
node config/migrate.js

# Wipes tbl_admins and creates ONE Super Admin + roles/product/fees/BRE policy
npm run prod:fresh-seed
# equivalent: node scripts/seed_data.js

# Deploy BRE rules
npm run bre:deploy

# First time: S3 versioning / encryption / CORS
npm run prod:deploy:s3
```

**Bootstrap Super Admin**

| Field | Value |
|-------|-------|
| Email | `admin@lendigomicrocare.com` |
| Password | `Alok@123` |

Override on the server if needed:

```env
BOOTSTRAP_ADMIN_EMAIL=admin@lendigomicrocare.com
BOOTSTRAP_ADMIN_PASSWORD=Alok@123
```

**Rotate this password immediately after first login.**

Do **not** run `npm run db:rebuild` on a database that already has customers.

### 4. Start API (PM2)

```bash
npm run pm2:start
pm2 save
pm2 startup   # enable boot persistence once
npm run verify:cache   # optional Redis health check
```

### 5. Frontend build & deploy

From `frontend/`:

```bash
# Build-time env (example — use your real encryption key matching backend)
# VITE_API_BASE_URL=https://api.lendigomicrocare.com/api/v1
# VITE_PAYLOAD_ENCRYPTION_KEY=<same as backend PAYLOAD_ENCRYPTION_KEY>
# VITE_UPLOAD_VIA_BACKEND=false

npm ci
npm run build
# Deploy dist/ to nginx web root for loan.lendigomicrocare.com
```

Nginx snippets: [nginx-api-snippet.conf](./nginx-api-snippet.conf), [nginx-frontend-snippet.conf](./nginx-frontend-snippet.conf). Ensure API `client_max_body_size` ≥ 35m.

### 6. Smoke checks

1. Open `https://loan.lendigomicrocare.com` → Admin login with Super Admin credentials.
2. Confirm only one admin exists under Staff Users.
3. Open an application → Credit decision / bank link hits **svc.digitap.ai** (not DEMO).
4. Upload a document → lands in S3; signed URL works.

### Later deploys (existing data)

After the fresh bootstrap, use incremental updates only:

```bash
cd fintech-backend
git pull
npm ci
npm run prod:deploy      # migrations + BRE — keeps data
npm run pm2:restart
```

---

## One-command production deploy (recommended)

From `fintech-backend/` with production `.env` configured:

```bash
# 1. Install dependencies
npm ci

# 2. Database migrations + BRE (safe, incremental)
npm run prod:deploy

# 3. First deploy or S3 bucket change — also configure AWS bucket
npm run prod:deploy:s3

# 4. Start / restart API
npm run pm2:start
# or after code updates:
npm run pm2:restart
```

### Script options

```bash
# Preview steps without executing
node scripts/production-deploy.js --dry-run

# Only SQL migrations (skip BRE)
node scripts/production-deploy.js --migrate-only

# Migrations + BRE + S3 versioning/encryption/lifecycle + CORS
node scripts/production-deploy.js --with-s3

# Add idempotent schema heal (extra column/index checks)
node scripts/production-deploy.js --with-s3 --heal
```

---

## Step-by-step (manual)

### 1. Environment file

Copy and fill production values in `fintech-backend/.env`:

```env
NODE_ENV=production
PORT=5000

# MySQL (RDS or managed MySQL)
DB_HOST=database-1.xxxxx.ap-south-1.rds.amazonaws.com
DB_PORT=3306
DB_USER=admin
DB_PASS=your_password
DB_NAME=beforesalary
DB_SSL=true
DB_SSL_CA=./certs/global-bundle.pem

```bash
# On the server (required once if certs/ is missing from git)
cd /var/www/LendigoMicroCare/LendigoMicro-Backend   # your deploy path
npm run rds:ca-bundle
# Or: curl -o certs/global-bundle.pem https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem
```

Newer code also auto-downloads the CA on first connect if `DB_SSL=true` and the file is missing.

CLI equivalent (password from Secrets Manager or .env):

```bash
curl -o certs/global-bundle.pem https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem
mysql -h "$DB_HOST" -P 3306 -u "$DB_USER" -p"$DB_PASS" \
  --ssl-mode=VERIFY_IDENTITY --ssl-ca=./certs/global-bundle.pem "$DB_NAME"
```

# JWT (strong secrets — not dev defaults)
JWT_SECRET=...
JWT_REFRESH_SECRET=...

# AWS S3
AWS_ACCESS_KEY=...
AWS_SECRET_KEY=...
AWS_REGION=ap-south-1
AWS_BUCKET=your-bucket-name
AWS_S3_SIGNED_URL_TTL=3600

# Redis — ioredis TCP (required for HTTP cache + rate limits; ~2–15ms RTT)
REDIS_HOST=your-upstash-host.upstash.io
REDIS_PORT=6379
REDIS_PASSWORD=your_redis_password
# Legacy REST vars are NOT used by cache middleware (safe to omit after TCP is set)

# BRE credit decision — DigiTap CRIF + Bank Data (PRODUCTION)
DIGITAP_BASE_URL=https://svc.digitap.ai
DIGITAP_CLIENT_ID=
DIGITAP_CLIENT_SECRET=
DIGITAP_CREDIT_LIVE_ENABLED=true
DIGITAP_CREDIT_LIVE_ENABLED=true
# DIGITAP_CREDIT_OTP_FIELD unused for CRIF (API Doc v1.1)
AA_MOCK_MODE=false
DIGITAP_BANK_DATA_LIVE_ENABLED=false
DIGITAP_BANK_CLIENT_NAME=
DIGITAP_BANK_PUBLIC_KEY_BASE64=
DIGITAP_CALLBACK_URL=https://api.lendigomicrocare.com/api/v1/credit-decision/aa/webhook
DIGITAP_RETURN_URL=https://loan.lendigomicrocare.com/admin/applications
# Never enable BRE_MOCK_CIBIL in production
NBFC_PARTNER_ID=LENDIGO_MICROCARE
BRE_MOCK_CIBIL=false
# Frontend URL (for S3 CORS + emails + auth cookies)
FRONTEND_URL=https://loan.lendigomicrocare.com
# Required when API is on api.* and app is on loan.* (same parent domain)
COOKIE_DOMAIN=.lendigomicrocare.com
```

### 2. Database — incremental migrations

Tracks applied files in `tbl_migrations`. Only **new** files in `migrations/` are executed.

```bash
npm run migrate
# equivalent to:
# node config/migrate.js && npm run bre:deploy
```

Recent performance migrations (apply on production if not yet applied):

- `054_admin_perf_indexes.sql`
- `055_admin_app_detail_indexes.sql`
- `056_admin_applications_list_indexes.sql`
- `057_loan_bre_perf_indexes.sql` through `061_admin_kyc_scale_indexes.sql`
- `062_blacklist_dashboard_perf_indexes.sql`
- `063_dsa_perf_indexes.sql`
- `064_admin_users_list_indexes.sql`
- `065_api_perf_indexes.sql` — API list perf indexes
- `065_settlement_status_align.sql` — settlement status enum + collection search fixes
- `066_customer_credit_policy.sql` — re-loan block / credit risk on user profile
- `067_credit_policy_settings.sql` — editable thresholds + notification toggles
- `068_admin_list_perf_indexes.sql` — admin applications list (call logs, status indexes)
- `070_role_menu_status_access.sql` — role menu status access for ops/collection managers
- `071_ai_credit_decisions.sql` — legacy (dropped by `083_drop_ai_credit_decisions.sql`)
- `083_drop_ai_credit_decisions.sql` — removes unused `tbl_ai_credit_decisions`
- `171_archive_and_remove_dsa_module.sql` — archives DSA data, retires its roles, and removes the live module schema

Verify:

```sql
SELECT filename, applied_at FROM tbl_migrations ORDER BY id DESC LIMIT 10;
```

### 3. BRE rules

```bash
npm run bre:deploy
```

Runs `scripts/deploy_bre_robust.js` — updates policy rules without wiping loans.

See **[BRE_CREDIT_DECISION.md](./BRE_CREDIT_DECISION.md)** for the rule-based credit-decision pipeline (generative AI removed).

### 3b. Credit decision (BRE + eligibility)

Requires BRE migrations / `bre:deploy`. No OpenAI/OpenRouter keys required.

```bash
# After migrate + bre:deploy
npm run pm2:reload
```

Smoke test: Admin → open application → **Security Pipeline** → **Run credit decision**.

### 4. AWS S3 (once per bucket / after policy change)

Storage policy in `config/storagePolicy.js`:

- **Public:** `customers/{userId}/selfies/*` only  
- **Private:** KYC, bank statements, salary slips, e-sign, etc. (signed URLs via `GET /api/v1/upload/access-url`)

```bash
npm run s3:production   # versioning + SSE-S3 + lifecycle
npm run s3:cors         # browser upload from your frontend domain
```

### 5. Backend process

**2 GB RAM / 2 vCPU sizing** (default in `ecosystem.config.js`):

| Setting | Value | Why |
|---------|-------|-----|
| PM2 `instances` | `1` | Avoid L1 cache split + OOM on small RAM |
| `max_memory_restart` | `400M` | Headroom for OS, nginx, MySQL client |
| `node_args` | `--max-old-space-size=384` | Cap V8 heap per worker |
| MySQL `connectionLimit` | `10` | One pool × one worker on 2 GB |

Upgrade to **4 GB** before setting `instances: 2`.

**Client upgrades to a bigger server?** See **[SERVER_SCALING_AND_PM2.md](./SERVER_SCALING_AND_PM2.md)** for tier-by-tier PM2, MySQL pool, and deploy steps (2 GB → 4 GB → 8 GB → 16 GB).

```bash
npm run start:prod
# or PM2:
npm run pm2:start
npm run pm2:logs
```

### 5b. Cache health check (after deploy)

```bash
node scripts/verify-cache-health.js
```

Confirms `REDIS_HOST` / `REDIS_PORT`, Redis ping, and migrations `065_api_perf_indexes`, `068_admin_list_perf_indexes`, `070_role_menu_status_access`.

**X-Cache monitoring** — repeat the same GET within TTL (no `_ts` in URL):

```bash
curl -sI -H "Cookie: adminAccessToken=YOUR_TOKEN" \
  "https://api.lendigomicrocare.com/api/v1/admin/applications?page=1&limit=20"
```

| Header | Meaning |
|--------|---------|
| `X-Cache: HIT-L1` | In-process hit (~20–80ms server time) |
| `X-Cache: HIT-L2` | Redis hit (~80–200ms with overhead) |
| *(absent)* | MISS or cache bypass (`_ts` in URL, mutation within TTL) |

Alert if HIT rate &lt; 40% on list endpoints or p95 &gt; 500ms sustained.

### 6. Frontend

```bash
cd ../frontend
npm ci
npm run build
# Deploy dist/ to Nginx / S3+CloudFront / your host
```

Set `VITE_API_BASE_URL=https://api.your-domain.com/api/v1`

---

## Fresh production database (empty server)

If the database is **empty** (no `tbl_users`):

1. `node config/migrate.js` — detects fresh install and applies `config/beforesalary_full.sql`, then pending migrations.
2. `node scripts/seed_data.js` — initial admin/roles (if you use seed script).
3. `npm run bre:deploy`
4. `npm run s3:production && npm run s3:cors`

Do **not** use `db:rebuild` on the server; use migrate + seed instead.

---

## Deployment checklist

- [ ] Backup MySQL before migrate (`mysqldump` or RDS snapshot)
- [ ] `.env` production secrets set (no dev JWT keys)
- [ ] `npm run prod:deploy` completed without errors
- [ ] `tbl_migrations` shows latest files applied
- [ ] S3: `npm run prod:deploy:s3` (first time)
- [ ] `node scripts/verify-cache-health.js` passes (Redis TCP + perf migrations)
- [ ] Smoke test: Security Pipeline → **Run credit decision** on a test application
- [ ] Repeat GET `/admin/applications` shows `X-Cache: HIT-L1` or `HIT-L2` (no `_ts`)
- [ ] Frontend built and deployed
- [ ] Smoke test: user login, eligibility, selfie, admin open application
- [ ] HTTPS on API and frontend

---

## Rollback

- **Code:** redeploy previous git tag + `pm2:restart`
- **DB:** restore RDS snapshot / mysqldump taken before migrate  
  (migrations are not auto-reversed)
- **S3:** versioning enabled — restore object version in AWS console if needed

---

## Troubleshooting

| Issue | Action |
|-------|--------|
| Migration fails on duplicate column | Often safe if column exists; check error. Fix SQL or mark migration applied manually after verifying schema. |
| `Cache MISS` slow admin | Run `verify-cache-health.js`; ensure no `_ts` on polls; repeat GET should show `X-Cache: HIT-L1` or `HIT-L2` |
| Login OK but **refresh sends user to login** | Frontend `loan.*` and API `api.*` are different origins. Set `NODE_ENV=production`, `FRONTEND_URL=https://loan.lendigomicrocare.com`, `COOKIE_DOMAIN=.lendigomicrocare.com` in backend `.env`, redeploy API (`pm2 restart`). Users must **log in once** after deploy so new cookies are set (`SameSite=None; Secure` + parent domain). |
| Admin login 403 `UserID: 4, Role: user` | Customer + admin shared `accessToken` cookie names (fixed: `adminAccessToken` / `adminRefreshToken`). Pull latest API, `pm2 restart`, log out, admin login again. |
| `/auth/me` 500 `panNumber is not valid JSON` | Bad `wf_editable_fields` in DB; API now uses safe parse. Deploy API restart. |
| Video upload: browser CORS + `413 Content Too Large` | **Not a CORS config bug.** Nginx rejected the body before Node (default `client_max_body_size` is 1m). On **api** host set `client_max_body_size 100m;` — see `docs/nginx-api-snippet.conf`, then `sudo nginx -t && sudo systemctl reload nginx`. App limit is **100 MB** per video. |
| Camera permission denied (selfie/video) | Nginx must **not** use `camera=()`. Use `camera=(self), microphone=(self)` — see `docs/nginx-frontend-snippet.conf`, then `sudo nginx -t && sudo systemctl reload nginx` |
| Selfie image 403 | Run `npm run s3:cors`; new uploads need `public-read` on selfies (see storage policy) |
| Private doc won't open | Use signed URL: `GET /upload/access-url?url=...` |
| BRE deploy fails | Check DB connection; run `npm run bre:deploy` alone and read logs |
| Settlement **Completed** filter empty | Run migration `065`; completed status is `settlement_paid` in DB |
| Cannot approve settlement | Only **operations_manager** or **super_admin**; cannot approve your own request |
| Digitap CRIF / Bank Data not live | Expected until Bank Data keys arrive. Then fill client_name + RSA key, set `DIGITAP_BANK_DATA_LIVE_ENABLED=true`, `AA_MOCK_MODE=false`; see DIGITAP_INTEGRATION.md; `pm2 restart fintech-api --update-env` |
| BRE gating — no decision result | Complete PAN, eKYC, bank verification first (expected behaviour) |

Full guide: **[BRE_CREDIT_DECISION.md](./BRE_CREDIT_DECISION.md)** · **[INCOME_BUREAU_ELIGIBILITY.md](./INCOME_BUREAU_ELIGIBILITY.md)**

---

## Credit & re-loan policy (KreditBee-style)

After `prod:deploy`, optionally seed BRE rules:

```bash
node scripts/seed_credit_policy_bre_rules.js
```

| Trigger | System action |
|---------|----------------|
| Settlement payment recorded | 12-month cool-off; heavy waiver (≥15%) → auto-blacklist |
| Loan marked **defaulted** | 24-month block + auto-blacklist |
| Low CIBIL (&lt;600 new / &lt;650 repeat) | Block at eligibility |
| Bureau settlement/default on CIBIL | Block |
| Recent rejection | 90-day cool-off |
| Blacklist | Block |

Borrower sees a clear message on the dashboard when blocked.

**Admin UI:** `/admin/credit-policy` (super admin / operations manager) — edit thresholds and SMS/email toggles.

**Per user:** Admin → Users → open user → **Credit** tab — view block reason, **Clear cool-off** or **Restore eligibility**.

**Daily cron (recommended 8 AM IST):**

```bash
node scripts/credit_policy_daily.js
```

Restores expired cool-offs and emails customers when `credit_notify_cooloff_end` is enabled.

---

## Collection settlements (maker–checker)

| Role | Can request | Can approve/reject | Can record payment |
|------|-------------|-------------------|-------------------|
| `collection_manager`, `operations` | Yes | No | Yes |
| `operations_manager`, `super_admin` | Yes | Yes (not own request) | Yes |

After **Record payment**: loan `closed`, EMIs `paid`, ledger `SETTLEMENT` entry, PTP/follow-up closed, `LOAN_SETTLED` event.

---

## Quick reference

```bash
# LOCAL DEV — wipes database
npm run db:rebuild

# PRODUCTION — safe
npm run prod:deploy
npm run prod:deploy:s3
npm run pm2:restart
```

**Docs:** [BRE credit decision](./BRE_CREDIT_DECISION.md) · [Income-Bureau eligibility](./INCOME_BUREAU_ELIGIBILITY.md) · [PM2 scaling](./SERVER_SCALING_AND_PM2.md)

## Security program (Items 7–9, 11–13)

See [docs/security/README.md](./security/README.md) for gap matrix, IR policy, insurance checklists, XDR/ZTNA runbook, tech inventory, and VA/PT schedule.

Production tips:
- Set \ADMIN_IP_ALLOWLIST\ to office/VPN/ZTNA egress CIDRs once ZTNA is live.
- Apply \docs/nginx-admin-allowlist.conf\ at the edge.
- Keep \DB_SSL=true\ and run Dependabot / pm run audit:ci\ before releases.
