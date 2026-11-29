# Easebuzz AutoCollect eNACH

Loan mandates and automatic EMI presentments use Easebuzz AutoCollect. Easebuzz merchant credentials are backend-only and must be provisioned in the API environment.

## Environment

Configure `EASEBUZZ_AUTOCOLLECT_ENABLED=true`, `EASEBUZZ_MERCHANT_KEY`, `EASEBUZZ_SALT`, and `EASEBUZZ_AUTOCOLLECT_BASE_URL`. Use `https://sandboxapi.easebuzz.in` for sandbox and `https://api.easebuzz.in` for production. Optional settings include `EASEBUZZ_SUB_MERCHANT_ID`, `EASEBUZZ_MANDATE_SUCCESS_URL`, `EASEBUZZ_MANDATE_FAILURE_URL`, and `EASEBUZZ_FRONTEND_RETURN_URL`.

Use `EASEBUZZ_AUTOCOLLECT_MOCK_MODE=true` for local/sandbox tests so no real bank debit is initiated.

Register `/api/v1/payment/easebuzz/autocollect/webhook` as the callback. Customer authorization is started at `/api/v1/payment/easebuzz/autocollect/redirect/:transactionId`; this endpoint reads the stored, encrypted form and posts it to Easebuzz.

## Presentment vs debit timeline (verified in code)

| Concept | Behaviour |
|---|---|
| Auto selection | Worker selects EMIs due in **T+N working days** (`advance_window_working_days`, default 2) **or overdue** (`due_date < today`). |
| Cutoffs | New automatic presents only run inside IST windows: **00:00–cutoff_morning** and **cutoff_evening–23:59** (defaults 07:00 / 20:00). Interval poll still settles already-submitted presentments. |
| `presentment_date` sent to Easebuzz | `resolvePresentmentDate(due_date)`: if due date is **after India today** → present on **due date**; if due today/overdue → **tomorrow** (Easebuzz forbids presentment_date = today). |
| Bank debit attempt | On the `presentment_date`, not on the day the API call was made (when presented early). |
| Mark paid locally | Only after Easebuzz debit status is `success` / `successful` / `completed`. Provider “accepted presentment” is **not** treated as paid. |
| Cancel / recall | **Presentment cancel**: ops can cancel/void individual or bulk pending presentments (`POST .../debits/cancel`). Provider recall only runs when `EASEBUZZ_PRESENTMENT_CANCEL_PATH` is set; otherwise **local void** + alert (bank may still debit). Mandate/UMRN is **not** revoked. Preclosure / full pay-off auto-attempts cancel for open EBDR rows. |

## Collection modes

Stored in `tbl_enach_collection_settings` (admin API under `/payment-gateway/collection-settings`):

- **automatic** — worker presents eligible EMIs; manual present also allowed if `manual_enabled`
- **manual** — worker skips **new** presents; team uses manual/bulk present
- **hybrid** (default) — both automatic and manual

`auto_enabled=false` is an emergency stop for **new** automatic submissions only; already-submitted presentments continue to settle. Mandates are never deleted when auto is turned off.

## Lifecycle

After e-sign and verified bank details, the API generates an access key, stores the mandate request, and provides the customer with a secure authorization link. Easebuzz callbacks are treated as notifications only; the API checks the mandate list with its SHA-512 authorization hash before marking a mandate registered.

Debit merchant request numbers are stable per EMI: `EBDR{repaymentId}`. Pre-present validation nets partial payments, checks mandate ceiling, blocks open presentments, and excludes paid EMIs.

## Database

Run migrations `158_easebuzz_autocollect_enach.sql` and `191_enach_collection_center.sql` before deploying. The latter adds collection settings, duplicate-payment alerts, and presentment initiator metadata on `tbl_payment_transactions`.

## Operations

The API cannot authorize live requests until the merchant key, salt, enabled AutoCollect product, callback registration, and production API base URL have been supplied by Easebuzz. The API does not store plaintext bank account details in the hosted-form payload; sensitive mandate fields are AES-256-CBC encrypted before they are stored and submitted.

Collection Center APIs (operator admin):

- `GET/PATCH /admin/payment-gateway/collection-settings`
- `GET /admin/payment-gateway/collection-calendar`
- `GET /admin/payment-gateway/collection-dues`
- `GET /admin/payment-gateway/collection-summary`
- `POST /admin/payment-gateway/collection-validate`
- `GET/PATCH /admin/payment-gateway/collection-alerts/:id`
