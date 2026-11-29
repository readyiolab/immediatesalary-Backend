# How to Test T0–T6 Credit Decision (Credit Check)

You can test **right now** — no new deploy needed beyond a backend restart so it loads the new rule engine.

**Related:** [BRE_CREDIT_DECISION.md](./BRE_CREDIT_DECISION.md) · [CREDIT_MANAGER_CREDIT_DECISION_GUIDE.md](./CREDIT_MANAGER_CREDIT_DECISION_GUIDE.md)

---

## When can I test?

| Step | Ready? |
|------|--------|
| Code already in repo (rule pack + engine + UI) | Yes |
| Unit tests (no UI / no login) | Yes — run anytime |
| Admin UI “Run credit check” | Yes — after **backend restart** + DigiO KYC steps 1–4 done on an application |
| Real CIBIL + Finvu AA | Only when provider keys are set (production-like) |

**Restart backend once** after pulling these changes (the process that listens on port 5000). Frontend Vite HMR usually picks up `CreditDecisionSheet` without a full reload; hard-refresh if the sheet looks old.

---

## 1. Quick unit test (30 seconds)

From `fintech-backend`:

```bash
node scripts/test-bre-credit-decision.js
```

Expect: `14 passed, 0 failed`.

This checks T0–T6 condition parsing, mock PAN A/B/C/D routes, and scorecard — no DB, Finvu, or CIBIL API.

---

## 2. Admin UI test (recommended)

### Preconditions

1. Backend running (`npm start` in `fintech-backend`).
2. Frontend running (`npm run dev` in `frontend`).
3. Log in as **admin / credit manager**.
4. Open a loan application where DigiO KYC is done:
   - Step 1 Aadhaar  
   - Step 2 PAN  
   - Step 3 Bank deposit  
   - Step 4 Selfie  

Until those four are done, **Run credit check** stays disabled.

### Mock mode (easiest)

In `fintech-backend/.env` for local testing:

```env
NODE_ENV=development
BRE_MOCK_CIBIL=true
AA_MOCK_MODE=true
```

If `BRE_MOCK_CIBIL` is unset/`false` but `NODE_ENV=development` and **no** `CIBIL_PROVIDER_API_URL`, mock CIBIL still turns on automatically.

Restart backend after changing `.env`.

### What the customer’s PAN last letter does (mock)

| PAN ends with | Expected after Run credit check |
|---------------|----------------------------------|
| **A** | `PRE_APPROVED` immediately (no bank wait). Score badge may show. |
| **B** | `AWAITING_AA_CONSENT` → click **Check again after customer approves** → `APPROVED` or `MANUAL_REVIEW` + fired rules + score |
| **C** | `REJECTED` (hard bureau / dirty bank rules, e.g. 90+ DPD) |
| **D** | Needs AA → usually `MANUAL_REVIEW` after resume |

Use an application whose stored PAN ends with A/B/C/D, or temporarily set mock PAN in profile for that user.

### Click path

1. Application detail → top bar **Run credit check**.
2. Side sheet opens: verdict badge, optional **Score X/100**, **Fired rules** by tier (T0/T1/T1B…), not-evaluated count, step-by-step trail.
3. If waiting for bank: copy customer message → (mock) click **Check again after customer approves**.
4. Staff still saves final outcome on the **Decision** tab (suggestion only).

### What you should see (v1)

- Messages mentioning **tiered pack** / rule ids like `T1B-04`, `T3-CIBIL`.
- Some rules listed as **not evaluated** (payday, FOIR, etc.) — expected until richer bank/bureau features exist.
- Classic **Risk Engine / AdminBRE** tab unchanged.

---

## 3. API test (optional)

With an admin JWT:

```http
POST /api/v1/credit-decision/{applicationNumber}
POST /api/v1/credit-decision/{applicationNumber}/resume
GET  /api/v1/credit-decision/{applicationNumber}/latest
```

Response fields to check:

- `finalVerdict`
- `composite_score`
- `fired_rules[]` (`rule_id`, `tier_id`, `action`, `message`)
- `not_evaluated_rules[]`
- `reasoning_trail[]`
- `suggested_terms`

---

## 4. Checklist

- [ ] Unit script passes  
- [ ] Backend restarted after rule-engine deploy  
- [ ] KYC 1–4 complete on test app  
- [ ] PAN…**A** → PRE_APPROVED without AA wait  
- [ ] PAN…**B** → AA wait → resume → approve/review + score  
- [ ] PAN…**C** → REJECTED + fired hard-decline rule  
- [ ] Sheet shows fired rules grouped by tier  
- [ ] Decision tab still required for final staff action  

---

## Troubleshooting

| Problem | Fix |
|---------|-----|
| Run credit check disabled | Finish DigiO KYC steps 1–4 |
| Old thin verdicts / no fired rules | Restart backend; confirm `creditDecisionRules.json` loads (trail should mention tiered pack) |
| Always real CIBIL, not A/B/C/D | Set `BRE_MOCK_CIBIL=true` and restart; or clear `CIBIL_PROVIDER_API_URL` in local `.env` |
| AA stuck pending in mock | Ensure `AA_MOCK_MODE=true` (or no `AA_CLIENT_SECRET`), then Resume |
| Port 5000 already in use | Only one backend process; stop the extra `npm start` |

---

## Out of scope for this test pass

- Full 300+204 feature vendor accuracy  
- Auto-disburse without Decision tab  
- Classic AdminBRE rule CRUD (separate system)
