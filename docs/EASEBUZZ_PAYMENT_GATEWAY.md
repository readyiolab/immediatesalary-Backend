# Easebuzz Payment Gateway

Customer repayment checkout uses Easebuzz hosted checkout (`/payment/initiateLink`) and the merchant's key plus salt. The callback is registered at `POST /api/v1/payment/easebuzz/payment/callback`. The callback hash is checked, then transaction status is independently confirmed with Transaction API v2.1 before the repayment ledger is updated. Transaction API v1 is deprecated and is not used.

Use `EASEBUZZ_PAYMENT_ENABLED=true`, the merchant key and salt, and a public `API_PUBLIC_URL`. Sandbox base URL: `https://testpay.easebuzz.in`; production: `https://pay.easebuzz.in`. Easebuzz must be configured to post both success and failure returns to the callback URL. Keep the salt on the backend only.

The online checkout is enabled for a customer's pending or overdue scheduled instalment and charges its full amount. Part-payments, early closure, and settlement are not offered through this flow because they need their own partial ledger allocation and settlement validation. Admin-recorded part payments commit their payment record, repayment allocations, and double-entry ledger posting together; if ledger posting fails, the whole transaction is rolled back. EasyCollect links are intended for payment links, and transaction date-range lookup is reserved for reconciliation.
