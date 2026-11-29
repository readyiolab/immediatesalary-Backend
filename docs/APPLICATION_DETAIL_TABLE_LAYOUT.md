# Application Detail — Table Layout UI

Overview, User/Profile, and the operational tabs below use the same **professional table UI** (no card grids / dark hero panels).

---

## Tabs using this UI

| Tab | Layout |
|-----|--------|
| Overview | Label \| Value sections (Customer, Loan, Checks, Risk, Bank, Timeline) |
| User / Profile | Same label \| value tables |
| Documents | Column tables (Document, Detail, Status, Action) |
| History | Status transitions (label \| value) + Audit trail columns |
| Call logs | Observation log columns + Quick actions table |
| Journey | Summary + progression phase table |
| Repayments | EMI list columns + optional Prepay table |
| Breakdown | Summary / fees / bank as label \| value |
| Payout (Disbursement) | Gates, receiving account, checklist as tables |

---

## Visual hierarchy (polish)

- Section titles: bold navy (`#0A2E46`)
- Field values: bold / semibold so amounts, names, IDs stand out
- Labels: semibold slate (secondary)
- Buttons: shared `btnPrimary` (navy fill), `btnSecondary` (highlighted outline), `btnSuccess`, `btnDanger`
- Status pills: bold emerald / amber

Empty values stay muted italic `—`.


---

## How to verify

1. Open any loan application as admin.  
2. Click each tab listed above.  
3. Expect flat bordered tables with slate headers — not rounded marketing cards.  
4. Hard-refresh if Vite HMR did not pick up a tab.

---

## Files touched

- `tabs/OverviewTab.jsx`, `UserTab.jsx`
- `tabs/DocumentsTab.jsx`, `HistoryTab.jsx`, `CallLogsTab.jsx`, `JourneyTab.jsx`
- `tabs/RepaymentsTab.jsx`, `LoanBreakdownTab.jsx`, `DisbursementTab.jsx`
- `common/DetailTable.jsx`
