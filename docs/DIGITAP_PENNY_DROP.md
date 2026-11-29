# Digitap Penny Drop (Bank Account Verification)

Integration Guide v2.2.6 — sync API (webhook not required).

Replaces Digio V4 `verifyBankAccountV4` + Digio fuzzy match. Staff **Verify bank** on the KYC tab is unchanged.

## Env

```bash
DIGITAP_PENNY_LIVE_ENABLED=true
DIGITAP_PENNY_BASE_URL=https://apidemo.digitap.work   # prod: https://api.digitap.ai
# DIGITAP_PENNY_CLIENT_ID=     # optional; falls back to DigiLocker / DIGITAP_CLIENT_ID
# DIGITAP_PENNY_CLIENT_SECRET=
DIGITAP_PENNY_PAYMENT_MODE=IMPSPENNY   # or IMPS / UPIPENNY
```

Auth header: **`ent_authorization`** = Base64(`client_id:client_secret`) — not `Authorization: Basic`.

Production: whitelist the server public IP with Digitap. Fail-closed when `DIGITAP_PENNY_LIVE_ENABLED=true` and credentials are missing.

## Endpoints

| Call | Path |
|------|------|
| Verify | `POST /penny-drop/v2/check-valid` |
| Status | `GET /penny-drop/v2/check-status?transactionId=` or `clientRefNum=` |

Default payment mode is **IMPSPENNY** (IMPS penniless — no ₹1 fee). Override with `DIGITAP_PENNY_PAYMENT_MODE`.

## Behaviour

- `clientRefNum` is unique per attempt (`{loanRef}-pd-{timestamp}`) to avoid `E0011` duplicates.
- Beneficiary name sent from Aadhaar name → profile name → stored account holder name so Digitap returns `isNameMatch` / `matchingScore` (built-in threshold 70).
- Success = `model.status === SUCCESS` → `is_verified=1`, `wf_source=DIGITAP_PENNY_DROP`.
- On FAILED + `recommendedAction=AC_RETRY_TXN` + `digi:02`, one `check-status` poll before saving failed.
- Digio bank / fuzzy APIs are not called.

## UAT smoke (Guide §3)

| Case | Account | IFSC |
|------|---------|------|
| SUCCESS | `36666661234` | `SBIN0003375` |

Also exercise invalid account / `digi:02` → failed + retry messaging.

## Ops note

No webhook registration. Sync response is stored in `penny_drop_response`. Manual **Mark verified** path is unchanged.
