# Income-Bureau Loan Eligibility Engine

Additional credit-decision tier for Lendigo MicroCare. Runs **after** bureau / Account Aggregator data is available and **before** the suggested sanction amount is finalized in the credit-decision pipeline.

## Where it sits

```
fetch_cibil → classify_cibil
                 ├─ hard_reject ──────────────────────────────► END
                 └─ income_bureau_eligibility
                        ├─ pre_approve (amount capped) ───────► END
                        ├─ hard_reject / manual_review ───────► END
                        └─ request_aa → … → fetch_aa_report
                                              └─ income_bureau_eligibility
                                                    └─ final_decision_with_aa (amount capped)
```

Implementation:

| Piece | Path |
|-------|------|
| Engine | `modules/credit-decision/services/loanEligibilityEngine.js` |
| Tradeline parser | `modules/credit-decision/utils/bureauTradelines.js` |
| Verified income | `modules/credit-decision/utils/verifiedIncome.js` |
| Graph node | `nodeIncomeBureauEligibility` in `modules/credit-decision/graph/nodes.js` |
| Routing | `modules/credit-decision/graph/buildGraph.js` |
| Tables | `tbl_loan_eligibility_assessment`, `tbl_loan_eligibility_audit_log` |
| Migration | `migrations/082_loan_eligibility_engine.sql` |

Legacy DB BRE (`modules/bre/`) is **not** modified.

---

## Daily-rate ICR (product-aligned)

Lendigo short-term products use **`applied_interest_rate_daily`** (% per day) and **`tenure_days`**, not annual/months.

| Quantity | Formula |
|----------|---------|
| Monthly interest obligation | `amount × (daily_rate_pct / 100) × 30` |
| ICR | `verified_monthly_salary / monthly_interest_obligation` |
| Income-eligible amount (ICR ≥ 5) | `(salary / 5) / (daily_rate_pct/100 × 30)` |
| Stored `proposed_tenure_months` | `round(tenure_days / 30)` (derived) |
| Stored `proposed_interest_rate` | `daily_rate_pct × 365` (annual-equivalent for reporting) |

### ICR bands

| Band | Condition |
|------|-----------|
| `preferred` | ICR ≥ 6.0 |
| `eligible` | ICR ≥ 5.0 |
| `decline` | ICR < 5.0 → **reduce** to income-eligible amount (not hard-decline unless below product min) |

Illustrative example (matches unit test):

- Salary ₹40,000 verified, proposed ₹35,000, daily rate ≈ **0.614%**/day → ICR ≈ **6.2** (`preferred`)
- Highest comparable bureau personal loan ₹25,000
- `final_eligible_amount` = min(income_cap, 25000, product_max, 35000) = **₹25,000** → decision **`reduce`**

---

## Salary verification gate

Income is **verified** only when bank/AA analysis supports it:

1. `tbl_aa_consent_sessions.status = 'granted'` (or `fetch_type = 'aa_fetch'`), and
2. `tbl_bank_statements.analysis_status = 'completed'` with `analysis_report.estimated_monthly_income > 0`  
   (or AA + salary credits + declared income as a weaker path)

Declared-only `tbl_user_profiles.net_monthly_income` → **`unverified`** → decision **`decline`**, reason:  
`Income not verified — no automated approval permitted`.

---

## Bureau tradelines contract (`raw_report_json`)

Provider / simulator must supply:

```json
{
  "accounts": [
    {
      "account_type": "Personal Loan",
      "sanctioned_amount": 25000,
      "current_balance": 8000,
      "status": "active",
      "dpd": 0,
      "secured": false
    }
  ]
}
```

Aliases accepted: `tradelines`, `Accounts`; type fields `portfolio_type` / `type` / `loan_type`; amount fields `high_credit` / `amount` / `loan_amount`.

### Exclusion (secured — not used for comparable max)

Home / housing / mortgage, vehicle / auto / two-wheeler, gold loan, loan against property (LAP), anything marked `secured: true`.

### Comparable (unsecured personal / short-term)

Personal loan, consumer loan, payday, short-term, unsecured PL/STL.

| Situation | Behaviour |
|-----------|-----------|
| No `accounts[]` / parse failure | `refer_to_credit` — never auto-approve |
| Zero comparable active loans (thin file) | Bureau rule **non-binding**; `bureau_eligible_amount = income_eligible_amount` |
| Comparable loans present | `bureau_eligible_amount = MAX(sanctioned_amount)` |

### Secondary flags (override to `refer_to_credit`)

- Significant overdue / DPD on bureau row
- Active unsecured count > 4 (configurable)
- Enquiries last 30 days > 3 (configurable)

---

## Decision matrix

`final_eligible_amount = MIN(income_eligible, bureau_eligible, product_max, proposed)`

| Condition | Decision |
|-----------|----------|
| Salary unverified | `decline` |
| Bureau tradelines unavailable | `refer_to_credit` |
| Secondary bureau flags | `refer_to_credit` |
| Final &lt; product min | `decline` |
| Final &lt; proposed (≥ product min) | `reduce` |
| Final = proposed, no flags | `auto_approve` |

---

## APIs

Base: `/api/v1` (admin auth required)

| Method | Path | Purpose |
|--------|------|---------|
| `POST` | `/loan-applications/:applicationId/eligibility/assess` | Run assessment + audit insert |
| `GET` | `/loan-applications/:applicationId/eligibility` | Latest assessment + full audit history |
| `POST` | `/loan-applications/:applicationId/eligibility/exception` | Credit override |
| `GET` | `/admin/eligibility-exceptions?from=&to=&page=&limit=` | Portfolio exception report |

`:applicationId` accepts numeric id **or** `application_number` (resolved via `resolveApplicationRef`).

### Exception body

```json
{
  "override_amount": 30000,
  "justification": "At least twenty characters of credit rationale…"
}
```

Allowed roles (DB `role_code`): `credit_manager`, `underwriter`, `admin`, `super_admin`.

Sets `is_exception=true`, `exception_approved_by`, writes `event_type=exception` audit row.

---

## Schema

### `tbl_loan_eligibility_assessment`

Upserted by `application_id` (unique). Holds latest ICR/bureau/product caps, decision, flags JSON, exception fields. FK → `tbl_loan_applications`, exception approver → `tbl_admins`.

### `tbl_loan_eligibility_audit_log`

Insert-only snapshots (`event_type` = `assess` | `exception`) with `assessed_by`, `assessed_at`.

---

## Batch reassessment (optional)

Message type `ELIGIBILITY_REASSESS` on `bank.analysis.task` queue. Publish via `rabbitmqService.publishEligibilityReassess({ applicationId })`. Worker calls `assessEligibility` (sync fallback if RabbitMQ down).

---

## Tests

```bash
cd fintech-backend
npm test
```

Covers: illustrative reduce case, ICR&lt;5 reduction, unverified hard decline, thin-file non-binding bureau, exception justification rules.
