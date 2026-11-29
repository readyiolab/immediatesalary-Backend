# Loan Workflow — Staff Guide

Plain-language guide for Credit Managers, Underwriters, and Operations staff.

**Credit decision (CIBIL + bank AA):** See the dedicated guide → **[Credit Manager — Credit Decision Guide](./CREDIT_MANAGER_CREDIT_DECISION_GUIDE.md)** (how to use *Run credit decision*, what each verdict means, and what to do next).

## The pipeline in 6 steps

1. **Customer applies** — Application is submitted online.
2. **DigiO KYC** — Customer (or assisted staff) completes PAN, Aadhaar, bank penny-drop, and selfie checks.
3. **Risk engine (BRE)** — Runs automatically after all KYC checks pass.
4. **Credit decision (system suggestion)** — Staff runs **Run credit decision** on DigiO KYC tab (CIBIL + bank AA if needed). Read verdict; does not auto-approve.
5. **Human decision** — Credit Manager recommends; Underwriter sends offer or approves limit (Decision tab).
6. **Post-approval** — Customer accepts offer → video declaration → e-sign → NACH mandate → Operations disburses.

## Who does what

| Role | Main actions |
|------|----------------|
| **Credit Manager** | Complete KYC, run **Credit decision** (DigiO KYC tab), then **Recommend Approval** with amount on Decision tab, or Reject |
| **Underwriter** | **Send offer to customer** OR **Approve limit (internal sanction)**, or Reject |
| **Operations** | Disburse after customer completes video, e-sign, and mandate |
| **Super Admin** | Emergency override only — can save decisions when checklist is incomplete (logged) |

## Decision options (Underwriter / Admin)

| Action | What it means |
|--------|----------------|
| **Recommended (send to underwriter)** | Credit Manager sends case forward with recommended amount |
| **Send offer to customer** | Customer gets SMS/email link to accept; then video + e-sign |
| **Approve limit (internal sanction)** | Internal approval + sanction letter; customer still does video & e-sign before payout |
| **Reject** | Case closed with reason |

**Important:** Direct Approve does **not** skip video declaration, e-sign, or mandate. Money is only disbursed after those steps.

## Checklist before Recommend / Approve / Send Offer

All five must be green in the **Decision** tab:

- PAN Card Check (DigiO KYC → Step 2)
- Aadhaar eKYC (Step 1)
- Bank Account Check (Step 3)
- Selfie — face match + liveness (Step 4)
- Risk engine (BRE)

Normal staff **cannot save** until the checklist is complete. Super Admin sees **DIRECT OVERRIDE & SAVE** with a confirmation dialog — use only in emergencies.

## Flow diagram

```
Customer applies → Submitted
       ↓
DigiO KYC (PAN + Aadhaar + Bank + Selfie)
       ↓
BRE runs automatically
       ↓
Run credit decision (CIBIL + AA suggestion)  ← see CREDIT_MANAGER_CREDIT_DECISION_GUIDE.md
       ↓
Credit Manager → Recommend Approval (Decision tab)
       ↓
Underwriter → Send Offer  OR  Approve Limit
       ↓
Customer → Accept offer → Video → E-sign → Mandate
       ↓
Operations → Disburse
```

## Common questions

**Q: What is the difference between Send Offer and Direct Approve?**  
Both set an approved amount. Send Offer emails the customer to accept on their dashboard first. Direct Approve records internal sanction; the customer still completes video and e-sign afterward.

**Q: Can I approve without KYC?**  
No — unless you are Super Admin and confirm an emergency override.

**Q: Customer accepted the offer — what next?**  
They complete video declaration and e-sign. Operations handles disbursement from the Disbursement tab when status is ready.

**Q: What does “Run credit decision” do?**  
It checks CIBIL and sometimes bank (AA) and shows a suggestion (Pre-approved, Manual review, etc.). You still must **Recommend** or **Reject** on the Decision tab. Full guide: [CREDIT_MANAGER_CREDIT_DECISION_GUIDE.md](./CREDIT_MANAGER_CREDIT_DECISION_GUIDE.md).
