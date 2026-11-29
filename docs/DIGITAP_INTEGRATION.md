# Digitap CRIF + Bank Data Integration

Hard replacement of legacy CIBIL provider + Finvu AA with **Digitap Credit Analytics (CRIF)** and **Digitap Bank Data UI**.

## Environment

### Production (default when `NODE_ENV=production`)

```bash
DIGITAP_BASE_URL=https://svc.digitap.ai
DIGITAP_CLIENT_ID=                          # production credentials from Digitap
DIGITAP_CLIENT_SECRET=
DIGITAP_CREDIT_LIVE_ENABLED=true
# DIGITAP_CREDIT_OTP_FIELD=   # unused for CRIF (Experian-only); safe to omit
AA_MOCK_MODE=false
DIGITAP_BANK_DATA_LIVE_ENABLED=false        # flip true when Bank Data keys arrive
DIGITAP_BANK_CLIENT_NAME=
DIGITAP_BANK_PUBLIC_KEY_BASE64=             # production RSA public key (base64 PEM)
DIGITAP_BANK_REPORT_SUBTYPE=type1
DIGITAP_BANK_DELETE_BASE_URL=               # optional; defaults to https://svc.digitap.ai
# DIGITAP_AA_VENDOR=                        # production vendor only; never dashboard-aa-preprod
DIGITAP_CALLBACK_URL=https://api.lendigomicrocare.com/api/v1/credit-decision/aa/webhook
DIGITAP_RETURN_URL=https://loan.lendigomicrocare.com/dashboard?aa_txn=%s&aa_status=%s
DIGITAP_PDF_ALLOWED_HOSTS=ca-prod-info.s3.amazonaws.com,s3.amazonaws.com,svc.digitap.ai
DIGITAP_PDF_MAX_BYTES=15728640
DIGITAP_CIBIL_MAX_AGE_DAYS=30
BRE_MOCK_CIBIL=false
```

### Local UAT / DEMO only

```bash
DIGITAP_BASE_URL=https://svcdemo.digitap.work
DIGITAP_BANK_DELETE_BASE_URL=               # optional; defaults to https://svcdemo.digitap.ai
DIGITAP_CALLBACK_URL=https://<ngrok>/api/v1/credit-decision/aa/webhook
DIGITAP_RETURN_URL=http://localhost:5173/admin/applications
DIGITAP_AA_VENDOR=dashboard-aa-preprod
AA_MOCK_MODE=false
DIGITAP_PDF_ALLOWED_HOSTS=ca-prod-info.s3.amazonaws.com,s3.amazonaws.com,svcdemo.digitap.work,svc.digitap.ai
# DIGITAP_BANK_MAPPING_ENABLED=true         # Stage 2 only — after UAT fixture approved
```

If `DIGITAP_BASE_URL` is unset, [`dotenvConfig.js`](../config/dotenvConfig.js) uses `https://svc.digitap.ai` when `NODE_ENV=production`, otherwise DEMO.
## Migration

Run `086_digitap_integrations.sql` (via `npm run migrate` or `prod:migrate`).

## CRIF (Credit Analytics) — API Doc v1.1

- Auth: HTTP Basic (`client_id:client_secret`)
- Endpoint: `POST /credit_analytics/v2/cf`
- `prefill_lookup: "0"` — supply CM fields yourself (avoid Prefill service unless enabled)
- **No OTP** on CRIF (OTP applies to Experian Credit Analytics only)
- DOB: **`DD-MM-YYYY`**; gender: **`Male` / `Female`**
- **State: short code** (e.g. `UP`, `MH`) — full names like `Uttar Pradesh` return HTTP 400
- `report_type: "0"` — JSON only (BRE needs JSON; type `"1"` sample may omit `result_json`)
- Live gate: `DIGITAP_CREDIT_LIVE_ENABLED=true` + credentials only
- Result codes: `101` hit, `102` NTC, `103` name-not-found → manual review
- **Response shape (101, v1.1):** `result.result_json.parsed_data["B2C-REPORT"].REPORT-DATA.STANDARD-DATA`
  - Score: `SCORE[].VALUE`
  - Accounts: `TRADELINES[]` (hyphen keys: `ACCT-TYPE`, `DISBURSED-AMT`, `CURRENT-BAL`, `HISTORY[]`)
  - Summary: `ACCOUNTS-SUMMARY.PRIMARY-ACCOUNTS-SUMMARY` / `PERFORM-ATTRIBUTES`
  - Inquiries: `INQUIRY-HISTORY[]`
  - Identity: `DEMOGS.VARIATIONS[]`
- Mapper also supports legacy v1.0 `credit_report` snake_case
- Incomplete `101` **without usable `result_json`** fails closed — no second billable pull
- Fixtures: `digitap-crif-101-hardik.json` (legacy), `digitap-crif-101-b2c-v11.json` (v1.1)

## Bank Data UI

- Auth: **signature** — RSA-OAEP-SHA256 `{ payload, signature }` with `DIGITAP_BANK_CLIENT_NAME` + `DIGITAP_BANK_PUBLIC_KEY_BASE64`
- Auth: **header** — `Authorization: Basic` with `(DIGITAP_BANK_CLIENT_NAME || DIGITAP_CLIENT_ID)` + `DIGITAP_CLIENT_SECRET` (set `DIGITAP_BANK_AUTH_MODE=header`, or auto when RSA keys absent)
- **generateurl body (Digitap cURL):** `client_ref_num`, `txn_completed_cburl`, `destination: accountaggregator`, `return_url`, `mobile_num`, `consent_request[]` with `fetch_type: ONETIME`, `fi_types: ['DEPOSIT']`, `fi_date_range`. Do **not** send empty `institution_id`. Optional: `DIGITAP_AA_INSTITUTION_ID`, `DIGITAP_MULTI_AA=true`, `DIGITAP_AA_CONSENT_TEMPLATE_ID`, `DIGITAP_BANK_CONSENT_INCLUDE_PURPOSE=true`.
- **`fi_date_range.end_date` must be ≤ today** (Digitap AA UI fails on future dates; we clamp month-end to the current calendar day).
- Do **not** send top-level `aa_fetch_type`, `start_month`, or `end_month`.
- **institutions API:** `{ type: "accountaggregator", fi_types: "DEPOSIT" }`
- Lifecycle: `generateurl` → hosted URL → webhook/`statuscheck` → `retrievereport`
- Destination: `accountaggregator`
- **Production AA vendor:** omit `DIGITAP_AA_VENDOR` (Digitap client default) or set the **production** vendor Digitap assigns. `dashboard-aa-preprod` is SAAFE UAT only and is rejected at boot in production.
- **Until Bank Data keys arrive:** `DIGITAP_BANK_DATA_LIVE_ENABLED=false` — credit check uses CRIF only and skips hosted AA (no mock links to customers).
- **Go-live (header auth):** set `DIGITAP_BANK_AUTH_MODE=header`, `DIGITAP_CLIENT_ID` + `DIGITAP_CLIENT_SECRET`, `DIGITAP_BANK_DATA_LIVE_ENABLED=true`, `AA_MOCK_MODE=false`, confirm webhook URL with Digitap, then `pm2 restart fintech-api --update-env`.
- **Go-live (signature auth):** fill `DIGITAP_BANK_CLIENT_NAME` + `DIGITAP_BANK_PUBLIC_KEY_BASE64` instead.
- **SAAFE UAT:** set `DIGITAP_AA_VENDOR=dashboard-aa-preprod` (PDF §4.3.3) on DEMO only. Optional `DIGITAP_MULTI_AA=true`.
- **Delete (retention):** host `https://svcdemo.digitap.ai` (DEMO) or `https://svc.digitap.ai` (prod), path `/bank-data/delete`, body `{ txn_id: [...] }` (max 10), **Basic Auth only** — override with `DIGITAP_BANK_DELETE_BASE_URL` if needed
- Webhook requires `x-digitap-callback-type: TRANSACTION_COMPLETE`, rate-limited, idempotent
- **Never trust callback alone** — always verify with `statuscheck`
- Stage 1: persist raw JSON only when `DIGITAP_BANK_MAPPING_ENABLED=false` (manual review)
- Stage 2 (default for live type1 AA): map `banks[].accounts[].transactions` → metrics + analyser-shaped features → full BRE (`evaluateFullPhase`). Bank Feature Risk coverage becomes N/300; Waiting AA clears after resume.
- Optional override: `DIGITAP_BANK_MAPPING_ENABLED=true|false`. Auto-on when type1 AA JSON is detected.
- Fixture for tests: `tests/fixtures/digitap-aa-type1-aubank.json`
- If PM2 logs `Duplicate key(s) in .env: DIGITAP_RETURN_URL`, keep a single line: `DIGITAP_RETURN_URL=https://loan.lendigomicrocare.com/dashboard?aa_txn=%s&aa_status=%s`

## PAN-Aadhaar Link Verification

- Endpoint: `POST /validation/kyc/v1/pan_aadhaar_link`
- Hosts: `https://svc.digitap.ai` (production) and `https://svcdemo.digitap.work` (UAT)
- Auth: HTTP Basic (`DIGITAP_CLIENT_ID:DIGITAP_CLIENT_SECRET`)
- Configure `DIGITAP_PAN_AADHAAR_BASE_URL` only to override the environment default.
- Staff submit PAN and Aadhaar in the PAN verification form. Only `LINK-001` with `result_code: 101` marks the PAN verified; pending or other link codes do not.
- Aadhaar is sent to Digitap over HTTPS and is not stored in PAN verification records or application logs.

## Staff / Admin UI

- Credit Decision sheet shows **Open secure bank link** / **Copy link**
- Polls `/aa/status` while sheet open and awaiting consent
- CRIF summary + PDF (short-lived signed URL)
- Bank Data metrics + redacted JSON (never full raw in browser)

## Retention

```js
const { redactEligibleBankSessions } = require('./services/account-aggregator/digitapRetentionService');
await redactEligibleBankSessions({ complianceApproved: true, dryRun: false });
```

## Related docs

- [DIGITAP_DIGILOCKER.md](./DIGITAP_DIGILOCKER.md) — DigiLocker Aadhaar + PAN (Web URL)
- [DIGITAP_UAT_NGROK_TESTING.md](./DIGITAP_UAT_NGROK_TESTING.md) — local UAT with ngrok + `localhost:5173`

## Production AA go-live (keys expected in a few days)

Give Digitap this webhook (already in the API, no auth):

`https://api.lendigomicrocare.com/api/v1/credit-decision/aa/webhook`

Header Digitap must send: `x-digitap-callback-type: TRANSACTION_COMPLETE`

On the production server `.env` (header auth — Client ID + Secret from Minal):

```bash
DIGITAP_BASE_URL=https://svc.digitap.ai
AA_MOCK_MODE=false
DIGITAP_BANK_DATA_LIVE_ENABLED=true
DIGITAP_BANK_AUTH_MODE=header
DIGITAP_CLIENT_ID=<from Minal>
DIGITAP_CLIENT_SECRET=<from Minal>
# DIGITAP_BANK_CLIENT_NAME=              # only if Digitap gives a separate client name
DIGITAP_CALLBACK_URL=https://api.lendigomicrocare.com/api/v1/credit-decision/aa/webhook
DIGITAP_RETURN_URL=https://loan.lendigomicrocare.com/dashboard?aa_txn=%s&aa_status=%s
DIGITAP_BANK_MAPPING_ENABLED=true
```

Or signature auth:

```bash
DIGITAP_BANK_CLIENT_NAME=<from Digitap>
DIGITAP_BANK_PUBLIC_KEY_BASE64=<production RSA public key>
```

Then:

```bash
cd /path/to/fintech-backend
pm2 restart fintech-api --update-env
pm2 restart fintech-workers --update-env
```

Smoke (from the server, after live is on):

```bash
node scripts/check-aa-config.js
node scripts/test-digitap-aa-uat.js --mobile 98xxxxxxxx
```

`check-aa-config.js` prints why AA is off (e.g. `AA_MOCK_MODE=true`, missing keys, truncated `DIGITAP_RETURN_URL`).

Until then, applications that need bank data go to **manual review** on CRIF only. Do not point production at `svcdemo.digitap.work` or `dashboard-aa-preprod`.

## Related docs (continued)

- [BRE_CREDIT_DECISION.md](./BRE_CREDIT_DECISION.md)
- [CREDIT_FEATURE_VECTOR.md](./CREDIT_FEATURE_VECTOR.md)
