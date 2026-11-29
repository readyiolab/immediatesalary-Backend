# BRE Credit Decision Graph (CIBIL + Account Aggregator)

Deterministic rules pipeline (not AI/LLM). Each NBFC partner uses versioned JSON config (`tbl_bre_partner_config`) for score bands, AA rules, loan limits, plus a **T0–T6 tiered rule pack** (`creditDecisionRules.json`).

**For Credit Managers (plain language):** [CREDIT_MANAGER_CREDIT_DECISION_GUIDE.md](./CREDIT_MANAGER_CREDIT_DECISION_GUIDE.md) — what to click, what each verdict means, how to explain AA to customers.

**How to test (unit + UI + mock PAN):** [TEST_T0_T6_CREDIT_DECISION.md](./TEST_T0_T6_CREDIT_DECISION.md)

**Related:** [LOAN_WORKFLOW_STAFF_GUIDE.md](./LOAN_WORKFLOW_STAFF_GUIDE.md) · [PRODUCTION_DEPLOYMENT.md](./PRODUCTION_DEPLOYMENT.md)

---

## Staff summary (30 seconds)

| Verdict | Credit Manager action |
|---------|------------------------|
| PRE_APPROVED | Strong CIBIL — Recommend on Decision tab |
| APPROVED | Medium CIBIL + clean bank / scorecard pass — Recommend / forward |
| MANUAL_REVIEW | You decide after reading fired rules + Decision trail |
| REJECTED | Usually Reject with reason |
| AWAITING_AA_CONSENT | Customer must approve bank link → Resume |
| AA_CONSENT_TIMEOUT | Call customer to retry |

Full training doc: [CREDIT_MANAGER_CREDIT_DECISION_GUIDE.md](./CREDIT_MANAGER_CREDIT_DECISION_GUIDE.md).

---

## Flow

```
load_config → fetch_cibil → classify_cibil (T0 bureau + T1B + T3 CIBIL fast-track)
  ├─ hard decline / hard low     → hard_reject → END (REJECTED)
  ├─ CIBIL fast-track (750+)     → pre_approve → END (PRE_APPROVED)
  ├─ bureau hygiene hold         → manual_review_bureau → END (MANUAL_REVIEW)
  └─ needs bank                  → initiate_aa_consent → check_aa_consent
        ├─ granted  → fetch_aa_report → final_decision_with_aa (T0–T6 + T4 scorecard) → END
        ├─ pending  → END (AWAITING_AA_CONSENT)
        └─ timeout  → consent_timeout → END
```

| CIBIL band | AA required? | Typical outcome |
|------------|--------------|-----------------|
| 750+ excellent | No | `PRE_APPROVED` |
| 650–750 medium | Yes | `APPROVED` if clean AA + score, else `MANUAL_REVIEW` |
| &lt;650 low | Yes (exception) | Usually `REJECTED` or `MANUAL_REVIEW` if clean AA |
| NTC | Yes | `MANUAL_REVIEW` if clean AA |

### Tiered rule pack (v1)

| Tier | Role |
|------|------|
| T0 | Data hygiene (bureau + bank) |
| T1 / T1B | Hard auto-decline (bank / bureau) |
| T2 / T2B | Manual review triggers |
| T3 | Auto-approve fast-track (incl. CIBIL-only) |
| T4 | Weighted scorecard (mapped features only) |
| T5 | Product overlays (when product set) |
| T6 | Bank × bureau cross-checks |

**v1 feature coverage:** rules whose inputs are not available from current CIBIL/AA extractors are marked `NOT_EVALUATED` (they do not auto-decline). Fired rules, composite score, and not-evaluated count appear in CreditDecisionSheet and `tbl_bre_credit_runs.suggested_terms`.

Config keys: `rule_pack`, `score_blend`, `tiered_engine` in `defaultBreConfig.json`.

---

## API

| Method | Route | Access |
|--------|-------|--------|
| `POST` | `/api/v1/credit-decision/:applicationRef` | Admin |
| `POST` | `/api/v1/credit-decision/:applicationRef/resume` | Admin — after AA consent |
| `GET` | `/api/v1/credit-decision/:applicationRef/aa/status` | Admin |
| `POST` | `/api/v1/credit-decision/:applicationRef/aa/initiate` | Admin |
| `POST` | `/api/v1/credit-decision/aa/webhook` | Digitap Bank Data callback (verified via statuscheck) |

Audit rows: `tbl_bre_credit_runs` (migrations `072`–`074`).

---

## Environment

| Variable | Purpose |
|----------|---------|
| `NBFC_PARTNER_ID` | Config key (default `LENDIGO_MICROCARE`) |
| `BRE_MOCK_CIBIL=true` | PAN last-char CIBIL scenarios (dev) |
| `AA_MOCK_MODE=true` | Local only. Production never mocks AA hosted links; with Bank Data off, AA is skipped (CRIF-only). |
| `BRE_AUTO_CREDIT_DECISION=true` | Auto-run after CIBIL fetch in bank worker |
| `DIGITAP_*` | Digitap CRIF + Bank Data (see [DIGITAP_INTEGRATION.md](./DIGITAP_INTEGRATION.md)) |
| `BRE_MOCK_CIBIL=true` | Dev-only mock bureau (never in production) |
| `OPENAI_MODEL` | Optional (default `gpt-4o-mini`) |

---

## Mock PAN scenarios (dev)

| PAN ends with | CIBIL | AA | Expected |
|---------------|-------|-----|----------|
| A | 790 excellent | clean | `PRE_APPROVED` |
| B | 690 medium | clean | `APPROVED` / `MANUAL_REVIEW` (after AA) |
| C | 580 + 90 DPD | dirty | `REJECTED` |
| D | 620 low | clean | usually `MANUAL_REVIEW` |

Unit tests (no DB/API):

```bash
node scripts/test-bre-credit-decision.js
```

---

## Module layout

```
modules/credit-decision/
  config/defaultBreConfig.json
  config/creditDecisionRules.json   # T0–T6 rule pack
  config/breConfigSchema.js
  engines/featureMapper.js
  engines/tieredRuleEngine.js
  graph/state.js, nodes.js, buildGraph.js
  services/breConfigService.js, creditDecisionService.js, aaConsentService.js
  utils/decisionHelpers.js, cibilNormalizer.js
  integrations/mockCibilClient.js, mockAaClient.js
  routes/creditDecisionRoutes.js
```

---

## Admin UI

Application detail → **DigiO KYC** / header → **Run credit check**. If result is `AWAITING_AA_CONSENT`, open/share the Digitap secure bank link, then use **Check again after customer approves** (or wait for automatic poll while the sheet is open).

See also: [DIGITAP_INTEGRATION.md](./DIGITAP_INTEGRATION.md), [CREDIT_FEATURE_VECTOR.md](./CREDIT_FEATURE_VECTOR.md).

CreditDecisionSheet shows verdict, composite score, fired rules by tier, and not-evaluated count.

Verdicts are **suggestions only** in v1 — staff still save Recommend/approve via the **Decision** tab. Train staff with [CREDIT_MANAGER_CREDIT_DECISION_GUIDE.md](./CREDIT_MANAGER_CREDIT_DECISION_GUIDE.md).
