# Production Digitap + AarshFinconDB cutover

## Runtime

| Setting | Value |
|---------|--------|
| `DB_NAME` | `AarshFinconDB` |
| DigiLocker / Penny | `https://api.digitap.ai` + `LIVE_ENABLED=true` |
| E-Sign | `https://api.digitap.ai/ent` + `LIVE_ENABLED=true` |
| Face / CRIF | `https://svc.digitap.ai` + Face `LIVE_ENABLED=true` |

Set real `DIGITAP_CLIENT_ID` / `DIGITAP_CLIENT_SECRET` (production) on the server. Placeholders will fail Digitap calls.

On the production host: `NODE_ENV=production`, then restart (e.g. `pm2 restart fintech-api --update-env`).

## Migrations

Ensure applied on `AarshFinconDB`:

- `122_digitap_digilocker_kyc_type.sql`
- `123_digitap_esign_provider.sql`
- `124_bank_fuzzy_match_score.sql`

```bash
cd fintech-backend && node config/migrate.js
# or, for just the Digitap set:
cd fintech-backend && node scripts/apply-digitap-enum-migrations.js
```

## Digitap portal

Done (confirmed by Digitap, Aug 2026):

1. DigiLocker webhook registered: `https://api.lendigomicrocare.com/api/v1/kyc/digitap/digilocker/webhook`
2. `PULL_ALL_DOCS` active — Aadhaar + PANCR come from the default document set. Do **not** set `DIGITAP_DIGILOCKER_USE_REQUIRED_DOCS` / `DIGITAP_DIGILOCKER_REQUIRED_DOCS`.

3. E-Sign webhook registered by Digitap on 2026-08-31: `https://api.lendigomicrocare.com/api/v1/kyc/digitap/esign/webhook`. Delivery still to be proven by a real sign — **Check sign status** on the KYC tab is the fallback.
4. E-Sign template created in Enterprise Portal V3 (All Page Sign + Signer 1 coordinates): `DIGITAP_ESIGN_TEMPLATE_ID=ESIG33710469`. `ALL` was rejected as “template not found”. See [DIGITAP_ESIGN.md](DIGITAP_ESIGN.md).

Still open:

5. Penny Drop: whitelist server public IP; confirm the `digi:01` same-account retry window

## Smoke after restart

DigiLocker initiate → Verify bank → Match/Live selfie → Send to sign.

DigiLocker specifics to confirm:

- `generate-url` log line shows `hasRequiredDocs: false`
- Customer consents to **both** Aadhaar and PAN on the DigiLocker screen
- `pm2 logs fintech-api | grep -i "Digitap DigiLocker Webhook"` shows `status=Success`
- PAN tile reads **Verified via DigiLocker** (no manual Mark PAN needed)

For applications that completed DigiLocker before `PULL_ALL_DOCS` was active, PAN is missing. List them with `scripts/digitap-aadhaar-only-leads.sql` and use **Re-run DigiLocker (PAN)** on the Aadhaar tile.
