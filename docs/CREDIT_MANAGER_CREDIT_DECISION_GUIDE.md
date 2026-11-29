# Credit Decision — Guide for Credit Managers

**Who this is for:** Credit Managers, Underwriters, and team leads who review loan applications in the admin panel.

**You do not need to know coding or AI.** The system checks CIBIL score and (when needed) the customer’s bank statement, then shows a **suggestion**. **You** still take the final action on the **Decision** tab.

**Also read:** [Loan workflow (full pipeline)](./LOAN_WORKFLOW_STAFF_GUIDE.md) · [Technical reference (IT team)](./BRE_CREDIT_DECISION.md)

---

## In one sentence

After KYC is done, click **Run credit decision** on the DigiO KYC tab. The system reads CIBIL, may ask the customer for **bank consent (AA)**, and shows a result like *Pre-approved*, *Approved*, *Manual review*, or *Rejected*. That result **guides** you — it does **not** automatically approve or disburse the loan.

---

## Where to click in admin

1. Open the **application** from the applications list.
2. Go to the **DigiO KYC** tab (Security Pipeline area).
3. Make sure KYC steps are complete (PAN, Aadhaar, bank, selfie).
4. Click **Run credit decision**.
5. Read the **verdict** badge and **Decision trail** (step-by-step reasons).
6. Go to the **Decision** tab to **Recommend**, **Reject**, or (if you are Underwriter) **Send offer** / **Approve limit**.

```
DigiO KYC tab          →  Run credit decision  →  read suggestion
Decision tab           →  YOU save final outcome (Recommend / Reject / etc.)
```

---

## What the system checks (simple)

| Step | What it means |
|------|----------------|
| **CIBIL pull** | Credit bureau score and history (late payments, too many loans, etc.) |
| **Score band** | Company policy groups score into *Excellent*, *Medium*, or *Low* |
| **AA (Account Aggregator)** | For medium/low scores: customer approves on phone/app so we can see **bank statement** (salary credits, bounces, balance) |
| **Bank cleanliness** | System checks bounces, negative balance, gambling-type transactions |
| **Suggested amount** | If approved/pre-approved, a **cap** on amount and ROI from company policy |

**AA is not needed for very high CIBIL (750+)** in normal cases — bureau data is enough for a pre-approval suggestion.

---

## CIBIL score — what usually happens

| Customer CIBIL | Plain meaning | Is bank consent (AA) needed? | Usual system suggestion |
|----------------|---------------|------------------------------|-------------------------|
| **750 and above** | Strong credit history | Usually **no** | **Pre-approved** — good case, suggest amount |
| **650 – 749** | Okay but needs income proof | **Yes** — wait for customer AA consent | **Approved** if bank looks clean; else **Manual review** |
| **600 – 649** | Weak score | **Yes** (exception check) | Often **Manual review** or **Rejected** |
| **Below 600** | Very weak | Usually **no AA** — auto decline path | **Rejected** |
| **No CIBIL (new to credit)** | First-time borrower | **Yes** | **Manual review** if bank is very clean |

Exact numbers follow **company policy** (configured per NBFC). Your manager can confirm thresholds.

---

## Verdict on screen — what YOU should do

| Verdict (on screen) | Meaning in simple words | Your action |
|---------------------|-------------------------|-------------|
| **PRE_APPROVED** | CIBIL is strong; system suggests amount & ROI | Review case → on **Decision** tab use **Recommend Approval** (Credit Manager) with similar amount, or pass to Underwriter |
| **APPROVED** | CIBIL medium + bank statement clean | Strong case — **Recommend** or Underwriter **Send offer** / **Approve limit** |
| **MANUAL_REVIEW** | System is unsure — needs human judgment | Read **Decision trail**, check KYC/BRE tabs, then decide: Recommend, Reject, or ask for more documents |
| **REJECTED** | Policy says do not lend (score/red flags/dirty bank) | Usually **Reject** on Decision tab with clear reason; escalate to lead only if you disagree |
| **AWAITING_AA_CONSENT** | Waiting for customer to complete Digitap secure bank link | Share/open hosted URL → customer completes AA consent → click **Check again** (or wait for sheet auto-poll) |
| **AA_CONSENT_TIMEOUT** | Customer did not approve in time | Call customer to retry, or run credit decision again later |

**Important:** Until you save on the **Decision** tab, loan status does **not** change — even if the screen says Pre-approved or Approved.

---

## Account Aggregator (AA) — explain to customer

Use this when status is **AWAITING_AA_CONSENT**:

> “We need your permission to view your bank statement through the RBI-approved Account Aggregator (Digitap secure link). This is one-time consent. No password sharing. After you approve, we can complete your loan review.”

**Your steps:**

1. Run credit decision (or it runs after CIBIL fetch if auto-enabled).
2. See **AWAITING_AA_CONSENT**.
3. Customer completes consent on their device.
4. Click **Resume after AA consent**.
5. Read the new verdict and continue on **Decision** tab.

---

## How this fits with the Decision tab checklist

Two different checks work together:

| Check | Where | Purpose |
|-------|--------|---------|
| **KYC + BRE checklist** | Decision tab (left side) | PAN, Aadhaar, bank penny-drop, selfie, risk engine — **must be green** before you can Recommend / Approve / Send offer |
| **Credit decision run** | DigiO KYC tab | CIBIL + AA **policy suggestion** — helps you decide amount and whether case is strong |

You need **both**: green checklist **and** your judgment (using the credit decision result).

---

## Credit Manager daily workflow (recommended)

1. Open new / under-review applications.
2. Complete or verify **DigiO KYC** steps.
3. Click **Run credit decision** once KYC is complete.
4. If **AWAITING_AA_CONSENT** → follow up with customer → **Resume**.
5. Open **Decision** tab:
   - Green checklist → **Recommend Approval** with amount (match or below system suggestion).
   - **MANUAL_REVIEW** → add remarks, recommend or reject.
   - **REJECTED** → reject with reason for customer.
6. Underwriter takes recommended cases forward (offer / approve).

---

## What this is NOT

- **Not ChatGPT / AI guessing** — rules from company policy (CIBIL bands, bounce limits, etc.).
- **Not automatic disbursement** — Operations still disburses after video, e-sign, and mandate.
- **Not a replacement for your judgment** on borderline cases — **MANUAL_REVIEW** exists for that.

---

## Common questions (Credit Manager)

**Q: Screen says Pre-approved — can I skip Recommend?**  
No. You still **Recommend** (or Underwriter approves) on the Decision tab. The system only suggests.

**Q: Screen says Rejected — can I still Recommend?**  
Only with **Super Admin** emergency override on Decision tab (logged). Normal staff should follow policy or escalate to lead.

**Q: Customer has 700 CIBIL but AWAITING_AA — why?**  
Medium band needs bank verification. Wait for AA, then Resume.

**Q: Difference between BRE tab and Run credit decision?**  
**BRE tab** = internal rules engine on KYC data. **Run credit decision** = CIBIL bureau + optional bank (AA) for **lending suggestion**. Use both.

**Q: Who can click Run credit decision?**  
Any admin with access to the application (typically Credit / Underwriter). Customer never sees this button.

---

## Quick reference card (print-friendly)

```
┌─────────────────────────────────────────────────────────────┐
│  CREDIT MANAGER — CREDIT DECISION                           │
├─────────────────────────────────────────────────────────────┤
│  1. Finish DigiO KYC                                        │
│  2. DigiO KYC tab → Run credit decision                     │
│  3. Read verdict + Decision trail                           │
│  4. If AWAITING_AA → customer consents → Resume             │
│  5. Decision tab → green checklist → Recommend / Reject     │
│                                                             │
│  750+ CIBIL     → often PRE_APPROVED (no AA)                │
│  650–749        → AA needed → APPROVED or MANUAL_REVIEW     │
│  Weak / flags   → REJECTED or MANUAL_REVIEW                 │
└─────────────────────────────────────────────────────────────┘
```

---

## Training / explaining to new staff

When onboarding a new Credit Manager, walk through **one live application**:

1. Show DigiO KYC checklist.
2. Run credit decision together; read each line in **Decision trail**.
3. Show Decision tab checklist and **Recommend** flow.
4. Optional: show a case stuck on **AWAITING_AA** and how Resume works.

For IT / policy changes (score cutoffs, loan limits), see [BRE_CREDIT_DECISION.md](./BRE_CREDIT_DECISION.md).
