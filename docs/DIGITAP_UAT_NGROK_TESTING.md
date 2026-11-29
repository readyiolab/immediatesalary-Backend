# Digitap UAT / Demo Testing Guide (ngrok)

UAT base: [https://svcdemo.digitap.work/](https://svcdemo.digitap.work/)  
Local frontend: `http://localhost:5173`  
Local backend: `http://localhost:5000` (default)

## Critical rule: webhook ≠ frontend

| URL | Who calls it | Must be public? | Value |
|-----|----------------|-----------------|-------|
| **DIGITAP_CALLBACK_URL** (webhook) | Digitap servers → **your backend** | **Yes — use ngrok** | `https://<ngrok>/api/v1/credit-decision/aa/webhook` |
| **DIGITAP_RETURN_URL** (browser redirect) | Customer's browser after AA | Only if customer is not on your PC | `http://localhost:5173/admin/applications` for same-PC testing |

Do **not** put `localhost:5173` in the webhook. Digitap cannot reach your Vite app. The webhook must hit the **API**.

```
Customer phone / browser
        │
        ▼
 Digitap hosted bank UI  (svcdemo.digitap.work)
        │
        ├─ POST webhook ──► ngrok ──► localhost:5000 /api/v1/credit-decision/aa/webhook
        │
        └─ browser return ─► localhost:5173/admin/applications  (you only, same machine)
```

## 1. Start backend + frontend

```bash
# Terminal A — API
cd fintech-backend
npm start
# or: npm run start:dev

# Terminal B — Admin UI
cd frontend
npm run dev
# → http://localhost:5173
```

Confirm API health: `http://localhost:5000/health` (or your configured port).

## 2. Expose backend with ngrok

```bash
ngrok http 5000
```

Copy the HTTPS forwarding URL, e.g.:

```text
https://abc123.ngrok-free.app
```

Webhook you will use:

```text
https://abc123.ngrok-free.app/api/v1/credit-decision/aa/webhook
```

Notes:

- Free ngrok may show an interstitial page once — open the URL in a browser and click through so Digitap callbacks are not blocked.
- Restarting ngrok usually changes the subdomain → update `.env` and restart the API.
- Keep this ngrok process running for the whole UAT session.

## 3. `.env` for Digitap DEMO

In `fintech-backend/.env`:

```bash
# UAT / DEMO
DIGITAP_BASE_URL=https://svcdemo.digitap.work

DIGITAP_CLIENT_ID=your_client_id_here
DIGITAP_CLIENT_SECRET=your_client_secret_here

# CRIF live pull (billable on Digitap — enable only when ready)
DIGITAP_CREDIT_LIVE_ENABLED=true
DIGITAP_CREDIT_LIVE_ENABLED=true
# CRIF v1.1 does not use OTP — DIGITAP_CREDIT_OTP_FIELD is unused

# Bank Data UI live
DIGITAP_BANK_DATA_LIVE_ENABLED=true
DIGITAP_BANK_CLIENT_NAME=YourClientNameAsRegisteredWithDigitap
DIGITAP_BANK_PUBLIC_KEY_BASE64=...   # DEMO/UAT RSA public key from Digitap (base64 PEM body)
DIGITAP_BANK_REPORT_SUBTYPE=type1
# SAAFE sandbox (Bank Data UI PDF §4.3.3). Required for AA UAT account discovery.
DIGITAP_AA_VENDOR=dashboard-aa-preprod
AA_MOCK_MODE=false

# Webhook = ngrok → BACKEND (required)
DIGITAP_CALLBACK_URL=https://abc123.ngrok-free.app/api/v1/credit-decision/aa/webhook

# Browser return after AA — same PC OK with Vite
DIGITAP_RETURN_URL=http://localhost:5173/admin/applications

DIGITAP_PDF_ALLOWED_HOSTS=ca-prod-info.s3.amazonaws.com,s3.amazonaws.com,svcdemo.digitap.work,svc.digitap.ai
DIGITAP_PDF_MAX_BYTES=15728640
DIGITAP_CIBIL_MAX_AGE_DAYS=30

# Keep Stage-1 mapping OFF until fixture approved
# DIGITAP_BANK_MAPPING_ENABLED=true
```

Restart the API after every `.env` change (`Ctrl+C` then `npm start`, or `pm2 restart … --update-env`).

### What goes where (short)

| Env var | Example |
|---------|---------|
| `DIGITAP_CALLBACK_URL` | `https://abc123.ngrok-free.app/api/v1/credit-decision/aa/webhook` |
| `DIGITAP_RETURN_URL` | `http://localhost:5173/admin/applications` |
| Frontend URL for staff login | `http://localhost:5173/admin/login` |

If Digitap’s console also asks you to register a callback URL, enter the **same** ngrok webhook path (not `:5173`).

## 4. DB / migrations

```bash
cd fintech-backend
npm run migrate
```

Need at least `086_digitap_integrations.sql` (and `087` if using feature vectors). Boot log should show schema drift check OK.

## 5. End-to-end test steps

### A. KYC gates

On an application in admin (`localhost:5173`):

1. DigiO KYC → Aadhaar  
2. PAN  
3. Bank penny drop  
4. Selfie face match + liveness  

Until these four pass, **Credit check** is blocked.

### B. CRIF (Digitap Credit Analytics)

1. Open application → **Credit check**  
2. Backend should call DEMO/PROD: `POST {DIGITAP_BASE_URL}/credit_analytics/v2/cf` with Basic Auth  
   Body uses `prefill_lookup`, DOB `DD-MM-YYYY`, gender `Male`/`Female`, **no otp**.
3. Expect result codes: `101` hit / `102` NTC / `103` name-not-found  
4. On `101`, JSON is under `result.result_json.credit_report` (`scores.score_value`, `response[]` accounts). PDF (`result_pdf`) may be absent on DEMO — backend still accepts complete JSON.  
5. Check **CRIF** tab for score / tradelines (Hardik DEMO sample maps to score **754** / **9** accounts)  

Unit check (no live call):

```bash
cd fintech-backend
npx jest tests/digitapCrif.test.js --runInBand
```

If CRIF fails with config gate: set `DIGITAP_CREDIT_LIVE_ENABLED=true` + credentials, then restart API.

### C. AA / Bank Data (webhook path)

**Fast path (no full loan journey)** — from `fintech-backend`:

```bash
node scripts/test-digitap-aa-uat.js --mobile 98xxxxxxxx
```

Opens a Digitap hosted URL (`destination=accountaggregator`, `aa_vendor=dashboard-aa-preprod`). Complete SAAFE consent in the browser, then:

```bash
node scripts/test-digitap-aa-uat.js --status <request_id>
node scripts/test-digitap-aa-uat.js --report <txn_id>
```

**In-app path**

1. After bureau soft-route, staff gets a **hosted Digitap bank link**  
2. `generateurl` payload uses `consent_request[]` (purpose `103`, `DEPOSIT`, `ONETIME`) plus `aa_vendor` when `DIGITAP_AA_VENDOR` is set  
3. Copy / open link (or send to test phone)  
4. Complete bank consent on Digitap DEMO / SAAFE UI  
5. Digitap POSTs webhook to ngrok → backend; backend verifies with `statuscheck` then `retrievereport`  
6. Resume credit decision (auto or **Resume** on the sheet)  
7. Stage 1 today → raw JSON saved, underwriting often **MANUAL_REVIEW** until Stage-2 mapping is enabled  
8. Retention delete (if used) hits `https://svcdemo.digitap.ai/bank-data/delete` with Basic Auth + `{ txn_id: [...] }` (not RSA / not `.work`)  

Watch:

- API logs: `[AA Webhook] …`  
- ngrok inspector: `http://127.0.0.1:4040` → incoming `POST /api/v1/credit-decision/aa/webhook`  
- Admin **AA / Bank** tab status → `granted` / `report_ready`

### D. Manual webhook smoke (optional)

```bash
curl -X POST "https://abc123.ngrok-free.app/api/v1/credit-decision/aa/webhook" ^
  -H "Content-Type: application/json" ^
  -H "x-digitap-callback-type: TRANSACTION_COMPLETE" ^
  -d "{\"request_id\":\"TEST_ID_FROM_SESSION\",\"txn_id\":\"TXN\",\"status\":\"SUCCESS\"}"
```

Use a real `request_id` from `tbl_aa_consent_sessions.provider_request_id`. Forged IDs should not grant.

## 6. Checklist

- [ ] API on `:5000`, UI on `:5173`  
- [ ] `ngrok http 5000` running  
- [ ] `DIGITAP_BASE_URL=https://svcdemo.digitap.work`  
- [ ] Client id / secret set  
- [ ] Bank RSA public key + client name set (DEMO key, not prod)  
- [ ] `DIGITAP_AA_VENDOR=dashboard-aa-preprod` (SAAFE UAT)  
- [ ] `AA_MOCK_MODE=false` and `DIGITAP_BANK_DATA_LIVE_ENABLED=true`  
- [ ] `DIGITAP_CALLBACK_URL` = `https://<ngrok>/api/v1/credit-decision/aa/webhook`  
- [ ] `DIGITAP_RETURN_URL` = `http://localhost:5173/admin/applications`  
- [ ] API restarted after env change  
- [ ] KYC four gates done  
- [ ] Credit check pulls CRIF on DEMO  
- [ ] AA link completes; webhook visible in ngrok  
- [ ] AA / CRIF tabs show data  

## 7. Common failures

| Symptom | Fix |
|---------|-----|
| Webhook never arrives | ngrok down / wrong port / URL still `localhost` / free-ngrok interstitial |
| `DIGITAP_CREDIT_NOT_LIVE` | Set `DIGITAP_CREDIT_LIVE_ENABLED=true` + credentials; restart |
| Bank generateUrl signature error | Wrong DEMO public key or client name |
| AA UI is not SAAFE / wrong vendor | Set `DIGITAP_AA_VENDOR=dashboard-aa-preprod` and restart |
| `InvalidAAConsentRequestError` | Check `consent.expiry` (YYYY-MM-DD), purpose `103`, `fi_types: ['DEPOSIT']` |
| Return lands nowhere on phone | Expected: phone cannot open `localhost:5173`. Use same PC browser for UAT, or a public return URL later |
| CORS on webhook | Not relevant — Digitap server→server; CORS only affects browser |
| Mapping pending / MANUAL_REVIEW after report | Stage 1 by design until `DIGITAP_BANK_MAPPING_ENABLED=true` + fixture |

## 8. Prod vs DEMO reminder

| | DEMO / UAT | Production |
|--|------------|------------|
| Base URL | `https://svcdemo.digitap.work` | `https://svc.digitap.ai` |
| Keys | DEMO client id/secret + DEMO RSA key | Prod credentials |
| Callback | ngrok or staging API HTTPS | Real API HTTPS, e.g. `https://api.lendigomicrocare.com/api/v1/credit-decision/aa/webhook` |
| Return | `localhost:5173/...` OK for local | Real app URL |

Never point DEMO secrets at prod base URL (or the reverse).

## Related docs

- [DIGITAP_INTEGRATION.md](./DIGITAP_INTEGRATION.md) — product behaviour  
- [BRE_CREDIT_DECISION.md](./BRE_CREDIT_DECISION.md) — credit-check graph  
- [CREDIT_FEATURE_VECTOR.md](./CREDIT_FEATURE_VECTOR.md) — 504-feature shadow layer  
