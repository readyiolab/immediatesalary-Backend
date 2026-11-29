# Reconciliation test file

Use `reconciliation-test-statement.csv` on **Admin → Statement Reconciliation**.

## Before upload

1. Open **Admin → Repayments** and note pending EMI rows (status `pending` or `under_review`).
2. Each row has a UPI reference like `LNREP{id}` — the number is the repayment ID.
3. Edit the CSV and replace **101**, **102**, **103** in the narration with real pending repayment IDs.
4. Set **Deposit Amt.** to match the EMI amount in the system (within ₹1).

## What each test row does

| Row | Expected result |
|-----|-----------------|
| LNREP101 | Match if ID 101 is pending and amount matches |
| LNREP102 | Match if ID 102 is pending and amount matches |
| Withdrawal (debit) | Ignored (not a credit) |
| LNREP999 | Unmatched (ID not pending / not found) |
| IMPS vendor payout | Unmatched (no LNREP / UTR link) |
| LNREP103 | Match if ID 103 is pending and amount matches |

## Tips

- Save as `.csv` or open in Excel and **Save As → .xlsx** to test both formats.
- High-confidence auto-select only applies to **LNREP** and **UTR** matches.
- Max file size: **5 MB**, max **10,000** rows.
