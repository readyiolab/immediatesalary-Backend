# Immediate Salary DLT SMS Templates

Use these on your DLT portal (and keep the same wording in the SMS gateway). Variables must match the portal (`{#num#}` or `{#var#}`).

Live message builders live in `utils/notification/dltSmsTemplates.js` and must stay in sync with this file.

**Entity:** LENDIGO MICROCARE  
**PE Registration Id:** `1701160377744344676`  
**Header / Sender ID:** `AARSFL` (set via `SMSGW_FROM`)  
**OTP gateway:** `web.smsgw.in` HTTP API (`SMSGW_*` env)  
**OTP template id:** `1777179542956173348`  
**Category:** Transactional (OTP + payment reminders)

---

## SmartPing DLT vs SMSGW API (do not confuse)

| | SmartPing (`smartping.live`) | SMSGW (`web.smsgw.in`) |
|--|------------------------------|-------------------------|
| Purpose | DLT PE / headers / content templates | HTTP SMS send API |
| Login | Entity email (e.g. PE registered email) | **API username** issued by the SMS aggregator |
| Password | DLT portal password | **API password** issued with that username |
| Used in app? | No — ops only | Yes — `SMSGW_USERNAME` / `SMSGW_PASSWORD` / `SMSGW_FROM` |

Wrong API username returns gateway **error `01`**. Wrong password returns **error `04`**.

Copy the approved 6-character Header from SmartPing → Headers into `SMSGW_FROM`.

---

## 1. Login / Auth OTP (approved)

**Template type:** Transactional  
**Use case:** Customer login / mobile verification OTP  
**Gateway:** `https://web.smsgw.in/smsapi/httpapi.jsp` with `pe_id` + `template_id`

**Approved DLT content:**

```text
Dear Customer, Your OTP for LENDIGO MICROCARE account verification is {#var#}. This OTP is valid for 2 minutes. Please do not share it with anyone.

Regards,
LENDIGO MICROCARE
```

| Variable | Meaning | Example |
|----------|---------|---------|
| `{#var#}` | 6-digit OTP | `482913` |

**Sample final SMS:**

```text
Dear Customer, Your OTP for LENDIGO MICROCARE account verification is 482913. This OTP is valid for 2 minutes. Please do not share it with anyone.

Regards,
LENDIGO MICROCARE
```

**Required production env (server `.env` only — never commit secrets):**

```env
AUTH_SMS_OTP_ENABLED=true
SMSGW_USERNAME=AKME
SMSGW_PASSWORD=PASSWORD
SMSGW_ACCEPT_LITERAL_PASSWORD=true
SMSGW_FROM=AARSFL
SMSGW_PE_ID=1701160377744344676
SMSGW_OTP_TEMPLATE_ID=1777179542956173348
# SMSGW_BASE_URL=https://web.smsgw.in/smsapi/httpapi.jsp
```

After editing production `.env`, run `npm run pm2:reload`, then:

```bash
npm run smsgw:check
npm run smsgw:test -- 8299109467
```

Success responses include `ackid` / `ack_id` (not ErrorCode `01` / `04`).

---

## 2. Payment reminder SMS

**Template type:** Transactional / Service Implicit  
**Gateway:** still 2Factor ADDON TSMS until a matching DLT template + smsgw template id are configured.

**Paste this in DLT:**

```text
Immediate Salary Reminder: Your payment of Rs {#var#} is due on {#var#}. Pay now to avoid late fees. {#var#}
```

---

## Important

- DLT rejects SMS if the live text does not **exactly** match the approved template (spaces, punctuation, newlines).
- Keep `AUTH_SMS_OTP_ENABLED=true` only when OTP delivery is working end-to-end.
- Placeholder `SMSGW_PASSWORD=PASSWORD` is rejected unless `SMSGW_ACCEPT_LITERAL_PASSWORD=true`.
