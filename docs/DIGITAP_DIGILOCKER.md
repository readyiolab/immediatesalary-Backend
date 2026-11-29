# Digitap DigiLocker (Aadhaar + PAN)

Integration Guide v2.5 — Web URL flow (not Android SDK).

## Production status (confirmed by Digitap, Aug 2026)

- `PULL_ALL_DOCS` is **ACTIVE**. Aadhaar and PANCR are in the default document set for our client ID, so `requiredDocs` must **not** be sent.
- The webhook is **registered**: `https://api.lendigomicrocare.com/api/v1/kyc/digitap/digilocker/webhook`
- **Mobile is required** for initiate (10-digit Indian number). Omitting it can yield Digitap hosted UI “Processing Error” after a successful `generate-url`.
- Until DLT (`AUTH_SMS_OTP_ENABLED=false` / `VITE_AUTH_SMS_OTP_ENABLED=false`), mobile entered on eligibility is synced to `tbl_users` and treated as verified. Turn both flags `true` when SMS OTP goes live.

## Env

```bash
DIGITAP_DIGILOCKER_LIVE_ENABLED=true
DIGITAP_DIGILOCKER_BASE_URL=https://apidemo.digitap.work   # prod: https://api.digitap.ai
# DIGITAP_DIGILOCKER_CLIENT_ID=     # optional; falls back to DIGITAP_CLIENT_ID
# DIGITAP_DIGILOCKER_CLIENT_SECRET=
# Do NOT set the two below. PULL_ALL_DOCS is active, so the default doc set
# already includes Aadhaar + PANCR. Passing requiredDocs when the enterprise
# config is inactive returns:
#   "Cannot use requiredDocs: PULL_ALL_DOCS config is not ACTIVE."
# DIGITAP_DIGILOCKER_USE_REQUIRED_DOCS=true
# DIGITAP_DIGILOCKER_REQUIRED_DOCS=AADHAAR,PANCR
DIGITAP_DIGILOCKER_HIDE_EXPLANATION=true
DIGITAP_DIGILOCKER_SEND_SMS=true
# DIGITAP_DIGILOCKER_WEBHOOK_URL=https://api.lendigomicrocare.com/api/v1/kyc/digitap/digilocker/webhook
# DIGITAP_DIGILOCKER_REDIRECT_URL=https://loan.lendigomicrocare.com/admin/applications
```

`requiredDocs` is only sent when `DIGITAP_DIGILOCKER_USE_REQUIRED_DOCS=true` (hard gate in `services/kyc/digitapDigilockerService.js`). Leave it unset.

## Webhook

`POST https://api.lendigomicrocare.com/api/v1/kyc/digitap/digilocker/webhook`

Expects Success/failure body; always returns HTTP 200. On Success the API calls `get-digilocker-details`, stores Aadhaar photo + DigiLocker files on S3, marks eKYC verified, and auto-verifies PAN when PANCR is present (no Digio Check PAN required).

Confirm delivery on the server with:

```bash
pm2 logs fintech-api | grep -i "Digitap DigiLocker Webhook"
```

## Staff flow

Application → KYC tab → **Start Aadhaar** → share/open DigiLocker `accessUrl` (also emailed to the customer) → customer consents Aadhaar + PAN → webhook completes both tiles.

## Aadhaar-only applications (before PULL_ALL_DOCS)

Applications that finished DigiLocker before Digitap enabled `PULL_ALL_DOCS` have Aadhaar verified but no PANCR, so PAN was never auto-verified.

- List them with `scripts/digitap-aadhaar-only-leads.sql` (read-only).
- On the KYC tab the Aadhaar tile shows **Re-run DigiLocker (PAN)**, which issues a fresh transaction. The customer must consent to PAN on the DigiLocker screen.
- Use **Mark PAN verified** only if the customer cannot complete DigiLocker again.
