# Digitap Digi-Sign (Aadhaar e-Sign)

SDK Integration Guide v1.9 — standalone URL flow (not Android / JS SDK embed).

Replaces Digio V2 `uploadpdf` for loan agreement signing. Staff **Send to sign** on the KYC tab is unchanged.

## Env

```bash
DIGITAP_ESIGN_LIVE_ENABLED=true
# Production MUST use api.digitap.ai — UAT docIds on prod SDK show "expired / contact enterprise"
DIGITAP_ESIGN_BASE_URL=https://api.digitap.ai/ent
# DIGITAP_ESIGN_CLIENT_ID=     # optional; falls back to DigiLocker / DIGITAP_CLIENT_ID
# DIGITAP_ESIGN_CLIENT_SECRET=
DIGITAP_ESIGN_TEMPLATE_ID=ESIG33710469   # exact portal template — must exist for this enterprise
# DIGITAP_ESIGN_REDIRECT_URL=https://loan.immediatesalary.com/dashboard?esign=success
# DIGITAP_ESIGN_ERROR_URL=https://loan.immediatesalary.com/dashboard?esign=error
# DIGITAP_ESIGN_WEBHOOK_URL=https://api.immediatesalary.com/api/v1/kyc/digitap/esign/webhook
```

Auth: **`Authorization: Basic`** Base64(`client_id:client_secret`) — same family as DigiLocker / eNACH.

**Ops:** Confirm `DIGITAP_ESIGN_BASE_URL` on the API host is `https://api.digitap.ai/ent` (code default is UAT if unset). Whitelist Immediate Salary redirect domains in the Digitap enterprise portal.

## Flow

1. Staff initiates → combined loan PDF generated locally
2. `POST /v1/generate-esign` → `docId` + S3 PUT URL + **`eSignUrl`** (Digitap-issued signing page)
3. `PUT` PDF to DigiTap (URL valid ~30 minutes)
4. Customer opens **Digitap’s `eSignUrl`** (stored as `signingLink` in `esign_response`).  
   Homemade `templateesignprocess.html?docId=...` is **fallback only** when Digitap omits `eSignUrl` — rebuilding that URL ourselves is a common cause of “link expired / contact enterprise”.
5. Webhook `POST /api/v1/kyc/digitap/esign/webhook` → download signed PDF → S3 → `esign_completed`
6. Fallback: `POST /v1/get-esign-doc` if webhook URL missing

Digitap registered the production webhook URL on 2026-08-31. Delivery is still unproven until a real customer signs, so keep using **Check sign status** if a signed application stays `sent`.

## Template — must be created in the Digitap portal

Guide v1.9 lists predefined templates `ALL` (sign all pages) and `DOC123` (first page, bottom right), but **they are not available unless Digitap enables them for your enterprise**.

**Production (2026-08-29):** `generate-esign` with `templateId=ALL` returned  
`Given esign doc template not found for the enterprise` (HTTP 401). The loan PDF still built; Digitap never issued a `docId`.

Digitap support (2026-08-31) confirmed the template must be created in **Enterprise Portal V3** — `https://dashboard.digitap.ai/login`.

Ops:

1. Log in to Enterprise Portal V3 → **Aadhaar e-Sign API**.
2. Create a new template (or edit an existing one).
3. Enable **All Page Sign** — the loan agreement is multi-page.
4. Open **Signer 1** and set single-signer, signature X/Y coordinates, and page number. Saved coordinates apply to all future requests using that template.
5. Save and copy the exact template name/ID (Digitap IDs look like `ESIG143707`; their sample cURL used that, it is **not** ours).
6. Set `DIGITAP_ESIGN_TEMPLATE_ID` to that value on the server — do not invent an ID.
7. Restart `fintech-api` (`pm2 restart fintech-api --update-env`) and retry **Send to sign**.

**Confirmed template ID: `ESIG33710469`** — created 2026-08-31 in Enterprise Portal V3 with **All Page Sign** enabled and Signer 1 coordinates set. The PDF uploaded in the portal's *Upload Document* section is only a sample used to position the signature; each borrower's real agreement is generated per application and pushed to the pre-signed PUT URL returned by `generate-esign`.

If the template is still missing, staff see: *E-sign template is not set up on Digitap…*

## Tracing a request

`generate-esign` returns `docId` and `transactionId`. Both are logged
(`[DigitapEsign] generate-esign ok docId=… transactionId=…`) and stored as JSON in
`tbl_esign_documents.esign_response` together with `templateId` and `uniqueId`.

## Webhook fallback — Check sign status

If a webhook is missed or delayed, a customer can sign without our DB updating.

`POST /api/v1/kyc/digitap/esign/:applicationId/status` (staff roles: admin, super_admin, operations, operations_manager, credit_manager) calls `/v1/get-esign-doc`, and if a signer state is `signed`, runs the same `handleEsignCompletion` the webhook uses (downloads the signed PDF to S3, completes step 5, unlocks e-mandate).

Staff trigger it with **Check sign status** on the KYC tab, next to Open / Copy link. The signed-document URL is valid 60 minutes and is downloaded immediately.

## Ops

- Migration: `123_digitap_esign_provider.sql` adds enum value `digitap`
- Digio e-sign is no longer called for new loan agreements
- Staff can **Open / Copy signing link** while waiting for the customer
- Mandate (step 6) still requires e-sign complete
