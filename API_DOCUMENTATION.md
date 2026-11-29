# Bharat Loan Fintech API Documentation

## Overview

This is a comprehensive fintech backend for a loan application system with the following features:

- **2-Factor Authentication** (OTP + Optional TOTP)
- **eKYC via DigiLocker**
- **Selfie Verification**
- **Bank Statement Integration** (Upload + Account Aggregator)
- **Residence Proof OCR**
- **E-Sign Integration**
- **Admin Dashboard**

## Base URL

```
http://localhost:5000/api/v1
```

## Authentication

All protected endpoints require a Bearer token in the Authorization header:

```
Authorization: Bearer <access_token>
```

---

## API Endpoints

### 1. Authentication (`/auth`)

#### Register - Send OTP
```http
POST /auth/register
Content-Type: application/json

{
  "mobile": "9876543210",
  "email": "user@example.com" // optional
}
```

#### Verify Register OTP
```http
POST /auth/register/verify
Content-Type: application/json

{
  "mobile": "9876543210",
  "otp": "123456"
}
```

#### Login - Send OTP
```http
POST /auth/login
Content-Type: application/json

{
  "mobile": "9876543210"
}
```

#### Verify Login OTP
```http
POST /auth/login/verify
Content-Type: application/json

{
  "mobile": "9876543210",
  "otp": "123456",
  "twoFactorToken": "123456" // Required if 2FA enabled
}
```

#### Resend OTP
```http
POST /auth/otp/resend
Content-Type: application/json

{
  "mobile": "9876543210",
  "otpType": "login" // or "register"
}
```

#### Refresh Token
```http
POST /auth/token/refresh
Content-Type: application/json

{
  "refreshToken": "<refresh_token>"
}
```

#### Logout
```http
POST /auth/logout
Authorization: Bearer <token>
Content-Type: application/json

{
  "refreshToken": "<refresh_token>"
}
```

#### Get Current User
```http
GET /auth/me
Authorization: Bearer <token>
```

#### Setup 2FA
```http
POST /auth/2fa/setup
Authorization: Bearer <token>
Content-Type: application/json

{
  "enable": true
}
```

#### Verify 2FA
```http
POST /auth/2fa/verify
Authorization: Bearer <token>
Content-Type: application/json

{
  "token": "123456"
}
```

#### Disable 2FA
```http
POST /auth/2fa/disable
Authorization: Bearer <token>
Content-Type: application/json

{
  "token": "123456"
}
```

---

### 2. Loan (`/loan`)

#### Check Eligibility
```http
POST /loan/eligibility/check
Authorization: Bearer <token>
Content-Type: application/json

{
  "pancard": "ABCDE1234F",
  "dob": "1990-01-15",
  "gender": "male",
  "personalEmail": "user@email.com",
  "employmentType": "salaried",
  "companyName": "ABC Corp",
  "nextSalaryDate": "2024-01-30",
  "netMonthlyIncome": 50000,
  "pincode": "110001"
}
```

#### Get Loan Settings
```http
GET /loan/settings
Authorization: Bearer <token>
```

#### Calculate Loan
```http
POST /loan/calculate
Authorization: Bearer <token>
Content-Type: application/json

{
  "principalAmount": 10000,
  "tenureDays": 15
}
```

#### Create Loan Application
```http
POST /loan/apply
Authorization: Bearer <token>
Content-Type: application/json

{
  "purpose": "medical",
  "purposeDescription": "Hospital bills",
  "principalAmount": 10000,
  "tenureDays": 15
}
```

#### Get User's Loan Applications
```http
GET /loan/applications?page=1&limit=10&status=submitted
Authorization: Bearer <token>
```

#### Get Loan Application Details
```http
GET /loan/applications/:applicationId
Authorization: Bearer <token>
```

#### Submit Loan Application
```http
POST /loan/applications/:applicationId/submit
Authorization: Bearer <token>
```

#### Get Application Progress
```http
GET /loan/applications/:applicationId/progress
Authorization: Bearer <token>
```

---

### 3. KYC (`/kyc`)

#### Initiate DigiLocker KYC
```http
POST /kyc/digilocker/initiate
Authorization: Bearer <token>
```

#### Get KYC Status
```http
GET /kyc/status
Authorization: Bearer <token>
```

Manual KYC bypass (`POST /kyc/manual` and `/kyc/digio/*/manual-verify`) has been removed. Complete Digio online verification instead. Previously disabled routes now return 404.

#### Upload Selfie
```http
POST /kyc/selfie/upload
Authorization: Bearer <token>
Content-Type: multipart/form-data

selfie: <file>
```

#### Get Selfie Status
```http
GET /kyc/selfie/status
Authorization: Bearer <token>
```

---

### 4. Documents (`/documents`)

#### Upload Bank Statement
```http
POST /documents/bank-statement/upload
Authorization: Bearer <token>
Content-Type: multipart/form-data

statement: <pdf_file>
bankName: "HDFC Bank"
accountNumber: "1234567890"
ifscCode: "HDFC0001234"
statementPassword: "optional_password"
fromDate: "2023-06-01"
toDate: "2023-12-31"
```

#### Get Bank Statement Status
```http
GET /documents/bank-statement/status
Authorization: Bearer <token>
```

#### Upload Residence Proof
```http
POST /documents/residence-proof/upload
Authorization: Bearer <token>
Content-Type: multipart/form-data

document: <file>
documentType: "electricity_bill"
documentPassword: "optional"
loanApplicationId: 1
```

Document Types:
- `electricity_bill`
- `gas_bill`
- `water_bill`
- `landline_bill`
- `broadband_bill`
- `credit_card_statement`
- `rent_agreement`
- `passport`
- `voter_id`
- `driving_license`

#### Get Residence Proofs
```http
GET /documents/residence-proof
Authorization: Bearer <token>
```

#### Delete Residence Proof
```http
DELETE /documents/residence-proof/:proofId
Authorization: Bearer <token>
```

#### Add Reference
```http
POST /documents/reference
Authorization: Bearer <token>
Content-Type: application/json

{
  "referenceType": "family",
  "referenceName": "Jane Doe",
  "referenceMobile": "9876543211",
  "referenceEmail": "jane@email.com",
  "relationship": "Sister",
  "loanApplicationId": 1
}
```

Reference Types: `family`, `friend`, `colleague`, `other`

#### Get References
```http
GET /documents/reference
Authorization: Bearer <token>
```

#### Delete Reference
```http
DELETE /documents/reference/:referenceId
Authorization: Bearer <token>
```

#### Add Disbursal Bank Details
```http
POST /documents/bank-details
Authorization: Bearer <token>
Content-Type: application/json

{
  "accountHolderName": "John Doe",
  "accountNumber": "1234567890123456",
  "confirmAccountNumber": "1234567890123456",
  "ifscCode": "HDFC0001234",
  "accountType": "savings"
}
```

#### Get Disbursal Bank Details
```http
GET /documents/bank-details
Authorization: Bearer <token>
```

#### Initiate E-Sign
```http
POST /documents/esign/initiate
Authorization: Bearer <token>
Content-Type: application/json

{
  "loanApplicationId": 1
}
```

#### Get E-Sign Status
```http
GET /documents/esign/status/:loanApplicationId
Authorization: Bearer <token>
```

#### Complete E-Sign Manually (Demo)
```http
POST /documents/esign/complete-manual
Authorization: Bearer <token>
Content-Type: application/json

{
  "loanApplicationId": 1
}
```

---

### 5. Admin (`/admin`)

*Requires admin role*

#### Get Dashboard Stats
```http
GET /admin/dashboard
Authorization: Bearer <admin_token>
```

#### Get All Users
```http
GET /admin/users?page=1&limit=20&status=active&search=9876
Authorization: Bearer <admin_token>
```

#### Get User Details
```http
GET /admin/users/:userId
Authorization: Bearer <admin_token>
```

#### Update User Status
```http
PATCH /admin/users/:userId/status
Authorization: Bearer <admin_token>
Content-Type: application/json

{
  "status": "blocked",
  "reason": "Suspicious activity"
}
```

#### Get All Loan Applications
```http
GET /admin/applications?page=1&limit=20&status=submitted
Authorization: Bearer <admin_token>
```

#### Get Loan Application Details
```http
GET /admin/applications/:applicationId
Authorization: Bearer <admin_token>
```

#### Update Loan Status
```http
PATCH /admin/applications/:applicationId/status
Authorization: Bearer <admin_token>
Content-Type: application/json

{
  "status": "approved",
  "approvedAmount": 10000
}
```

Status values: `under_review`, `approved`, `rejected`, `disbursed`, `closed`, `defaulted`

#### Initiate Disbursement
```http
POST /admin/applications/:applicationId/disburse
Authorization: Bearer <admin_token>
```

#### Get Activity Logs
```http
GET /admin/activity-logs?page=1&limit=50
Authorization: Bearer <admin_token>
```

#### Get All Settings
```http
GET /admin/settings
Authorization: Bearer <admin_token>
```

#### Update Settings (Super Admin only)
```http
PATCH /admin/settings
Authorization: Bearer <super_admin_token>
Content-Type: application/json

{
  "settings": [
    { "key": "interest_rate_per_day", "value": "1.5" },
    { "key": "max_loan_amount", "value": "50000" }
  ]
}
```

---

### 6. Utility (`/utility`)

#### Get Pincode Details
```http
GET /utility/pincode/110001
```

#### Validate IFSC Code
```http
GET /utility/ifsc/HDFC0001234
```

#### Health Check
```http
GET /utility/health
```

---

## Response Format

### Success Response
```json
{
  "status": 1,
  "message": "Success message",
  "data": { ... }
}
```

### Error Response
```json
{
  "status": 0,
  "message": "Error message",
  "errors": [ ... ]
}
```

---

## Application Flow

1. **Register** → Send OTP → Verify OTP → Get tokens
2. **Login** → Send OTP → Verify OTP (+ 2FA if enabled) → Get tokens
3. **Check Eligibility** → Submit PAN, DOB, Income details
4. **eKYC** → DigiLocker / Digio online verification
5. **Selfie Upload** → Face verification
6. **Bank Statement** → Upload PDF or use Account Aggregator
7. **Loan Offer** → Select amount and tenure
8. **Residence Proof** → Upload 2 documents
9. **Reference Details** → Add trusted contact
10. **Disbursal Bank Details** → Add bank account
11. **E-Sign** → Sign loan agreement
12. **Submit Application** → Wait for admin approval
13. **Disbursement** → Amount credited to bank

---

## Database Schema

See `config/migrate.js` for complete database schema with all tables:

- `users` - Main authentication
- `otps` - OTP storage
- `refresh_tokens` - JWT refresh tokens
- `user_profiles` - User eligibility data
- `ekyc_verifications` - KYC records
- `selfie_uploads` - Selfie verification
- `bank_statements` - Bank statement analysis
- `loan_applications` - Loan applications
- `residence_proofs` - Address proofs
- `reference_details` - Contact references
- `disbursal_bank_details` - Bank accounts
- `esign_documents` - E-Sign records
- `disbursements` - Disbursement tracking
- `repayments` - Payment tracking
- `application_steps` - Progress tracking
- `admin_activity_logs` - Admin audit trail
- `notifications` - User notifications
- `settings` - App configuration

---

## Admin Collection Legal Notices

The collection dashboard supports reviewable legal-notice batches for past-due, disbursed loan accounts. Each notice is rendered as an individual PDF from a saved account snapshot; batches are capped at 50 accounts. The creator can download a draft PDF for manual review. Only supervisor roles can confirm email delivery, and the worker rechecks the account snapshot before sending. Invalid, stale, or failed notices are reported separately and are not silently retried.

All routes below require an authenticated admin bearer token:

| Method | Route | Purpose |
| --- | --- | --- |
| `GET` | `/admin/collection/legal-notices/eligible?page=1&limit=25&search=` | List past-due accounts in the caller's collection scope |
| `POST` | `/admin/collection/legal-notices/batches` | Prepare a draft batch from `{ "loanApplicationIds": [123] }` |
| `GET` | `/admin/collection/legal-notices/batches` | List recent batches |
| `GET` | `/admin/collection/legal-notices/batches/:batchId` | Review borrower-specific snapshot and delivery status |
| `GET` | `/admin/collection/legal-notices/batches/:batchId/notices/:noticeId/pdf` | Download one notice PDF |
| `POST` | `/admin/collection/legal-notices/batches/:batchId/send` | Queue individual emails with `{ "confirmed": true }` |

Run the new migration (`184_legal_notice_batches.sql`) before enabling the workflow. Draft, sent, stale, and failed statuses are retained for audit. Account charges in the PDF remain subject to the executed agreement, ledger reconciliation, and applicable law; sending is always a separate human-confirmed action.

## Setup Instructions

1. Copy `.env.example` to `.env` and fill in values
2. Create MySQL database
3. Run migrations: `npm run migrate`
4. Start server: `npm run dev`

Default admin credentials:
- Email: admin@lendigomicrocare.com
- Password: Admin@123456



DELETE FROM `tbl_admins` WHERE `id` > 0;

INSERT INTO `tbl_admins` (`id`, `uuid`, `full_name`, `email`, `mobile`, `password`, `role`, `role_id`, `assigned_statuses`, `created_by`, `status`, `is_email_verified`, `two_factor_enabled`, `two_factor_secret`, `last_login`, `created_at`, `updated_at`) VALUES (1, '66956fc8-21c8-4d55-89fa-82af675d29a5', 'Alok kumar', 'psurya162@gmail.com', '8299109467', '$2a$10$hTeu7hHl9Ju1.jn5R7DDkePVnh15zLsJ./H2AvE4br04IKO4.qklW', 'super_admin', 1, NULL, NULL, 'active', 0, 0, NULL, '2026-02-14 04:34:18', '2026-01-14 13:12:19', '2026-02-14 10:04:18'), (3, '555ef67c-325e-40dd-80c8-ce8f1a2d3e00', 'Alok kumar ', 'alokkum9467@gmail.com', '', '$2a$10$ETJuVD84CuP.85aGK4XvWeZGU8q6q88S/DlX.PMN50y9zlfG9BYu6', '', 3, NULL, 1, 'active', 0, 0, NULL, '2026-02-14 04:17:37', '2026-02-02 10:47:20', '2026-02-14 09:47:37'), (5, '9b207436-06ad-4fad-8bea-f9d84361d697', 'khushi', 'backstreettrickstars@gmail.com', 'ADMIN-177000998', '$2a$10$GIKaDh9vDHBblMgkO/9hheG/xM5JMWdFNYiUrzslpIocJA.H91/QK', '', 4, NULL, 1, 'active', 0, 0, NULL, '2026-02-11 02:51:42', '2026-02-02 10:56:21', '2026-02-11 02:51:42'), (6, '8ef696d4-4dd9-43bd-a33c-ef164f243edf', 'surya Prakash', 'pk9092099@gmail.com', 'ADMIN-177001122', '$2a$10$I8WMbAwAVvOJ3cpdocei8ObHhMGLykulXoNfJn7IHs.FBBWlxZC3i', '', 5, NULL, 1, 'active', 0, 0, NULL, '2026-02-14 04:19:00', '2026-02-02 11:17:08', '2026-02-14 09:49:00'), (7, 'b5d31c1e-4af2-4378-ac15-6ab65daf77d7', 'Admin - Lendigo', 'lendigomicrocare1@gmail.com', '09958123306', '$2a$10$3MifME39KduS1/AWUMOvd.TLDqAHdpUqyeVsD./SHsQ7/mDFZ00IG', 'super_admin', 1, NULL, 1, 'active', 0, 0, NULL, '2026-02-11 03:05:38', '2026-02-10 02:55:53', '2026-02-11 03:05:37');