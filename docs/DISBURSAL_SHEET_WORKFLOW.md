# Disbursal Sheet Workflow (Ops)

Bank export + manual UTR punch. Loans are **not** marked disbursed until a human punches the bank reference.

## Flow

1. Customer completes e-sign → Easebuzz AutoCollect eNACH mandate → `payment_pending` + `mandate_status=registered`.
   - Ops/CM may use KYC **Step 6 → Manual Verify** (remark ≥ 10 chars) when an offline mandate needs verification. This sets the same `payment_pending` + `mandate_status=registered` (`POST /kyc/digio/mandate/manual-verify/:applicationId`).
2. Ops opens **Payment → Disbursal sheet**.
3. **Ready for payout** tab lists eligible leads (mandate registered, penny drop OK, video verified, not already queued).
4. Select rows → **Move Selected to Disbursal Sheet** (creates a batch + `tbl_disbursements` rows with `sheet_status=queued` — UI tab **Added to sheet**).
5. **Export for bank** (Operations Manager, Super Admin, and Underwriter / Approver) downloads XLSX with **unmasked** account numbers and marks rows `exported` (UI tab **Sent to bank**). Every export is audited.
6. Bank pays offline.
7. On **Sent to bank** tab → **Disbursal Update** → enter Reference No, Date, Remark → **Save**.
8. Punch runs `confirmDisbursement`: EMI schedule, loan → `disbursed` (UI tab **Disbursed**), ledger, customer email.

Fail path: mark failed → row `sheet_status=failed`, application returns to `payment_pending`.

## UI tab labels (ops-friendly)

| Tab label | Internal id / `sheet_status` |
|-----------|------------------------------|
| Ready for payout | `eligible` (not on sheet yet) |
| Added to sheet | `queued` |
| Sent to bank | `exported` |
| Disbursed | `completed` / `punched` |

## APIs

| Method | Path |
|--------|------|
| POST | `/api/v1/kyc/digio/mandate/manual-verify/:applicationId` (ops bypass until Digitap live) |
| GET | `/api/v1/admin/disbursal-sheet/eligible` |
| POST | `/api/v1/admin/disbursal-sheet/move` |
| GET | `/api/v1/admin/disbursal-sheet?tab=queued\|exported\|completed` |
| GET | `/api/v1/admin/disbursal-sheet/mis-export?tab=&from=&to=&search=&mobile=` |
| GET | `/api/v1/admin/disbursal-sheet/:batchId/export` |
| POST | `/api/v1/admin/disbursal-sheet/:disbursementId/punch` |
| POST | `/api/v1/admin/disbursal-sheet/:disbursementId/fail` |

## Bank export columns (Export for bank)

| Column | Source |
|--------|--------|
| S.No. | Row Index |
| Lead ID | `lead_id` (`LM…`) |
| Loan No | `loan_account_number` (`LAN…`) |
| Sanction Amount | `approved_amount` / `principal_amount` |
| Disbursal Amount | `disbursement_amount` / `d.amount` |
| Total Deduction | `total_deductions` / fee calculation |
| Bank Holder Name | `account_holder_name` |
| Account No | `account_number` (unmasked in export) |
| IFSC | `ifsc_code` |
| Bank Name | `bank_name` |
| Customer ID | `users.customer_code` (`CUS…`) |
| Date of Disb | `disbursal_date` / `disbursed_at` / export date |

## MIS export (Download MIS)

Ops CSV with product / CM / demographics / fee / sanction / disbursal columns for the **current tab** filters. Separate from the bank payout XLSX.

## Migration

```bash
cd fintech-backend
npm run migrate   # applies pending SQL migrations, including 158_easebuzz_autocollect_enach.sql
```

## UI

- KYC Step 6: **Manual Verify** (remark-gated) when Easebuzz eNACH completion is unavailable.
- Admin: `/admin/disbursal-sheet`
- Per-app Payout tab: **Apply bank reference** only after e-mandate is registered (marks disbursed). Batch export remains on Disbursal Sheet.
