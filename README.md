# Bharat Loan - Fintech Backend

A comprehensive Node.js backend for a loan application system with 2-Factor Authentication, eKYC, and multiple integrations.

## Features

- 🔐 **2-Factor Authentication** - OTP via SMS/Email + Optional TOTP (Google Authenticator)
- 📱 **eKYC Integration** - DigiLocker API for Aadhaar/PAN verification
- 🤳 **Selfie Verification** - Face matching with KYC photo
- 🏦 **Bank Statement** - Upload PDF or Account Aggregator integration
- 📄 **Document OCR** - Residence proof verification
- ✍️ **E-Sign** - Digital signature for loan agreements
- 👨‍💼 **Admin Dashboard** - Complete loan management
- ☁️ **Cloudinary** - Document storage

## Tech Stack

- **Runtime:** Node.js
- **Framework:** Express.js
- **Database:** MySQL
- **Authentication:** JWT + TOTP (Speakeasy)
- **File Upload:** Multer + Cloudinary
- **SMS:** Twilio
- **Email:** Nodemailer

## Quick Start

### Prerequisites

- Node.js 18+
- MySQL 8+
- Cloudinary account
- Twilio account (for SMS)

### Installation

```bash
# Clone repository
git clone <repo-url>
cd fintech-backend

# Install dependencies
npm install

# Copy environment file
cp .env.example .env

# Edit .env with your credentials
nano .env

# Run database migrations
npm run migrate

# Start development server
npm run dev
```

### Environment Variables

```env
# Server
NODE_ENV=development
PORT=5000

# Database
DB_HOST=localhost
DB_USER=root
DB_PASS=password
DB_NAME=lendigo_microcare_db

# JWT
JWT_SECRET=your_secret_key
JWT_EXPIRES_IN=7d

# AWS S3 (per-customer folders: lendigo-microcare/customers/{userId}/{category}/)
AWS_ACCESS_KEY=your_access_key
AWS_SECRET_KEY=your_secret_key
AWS_REGION=ap-south-1
AWS_BUCKET=your-bucket-name
AWS_S3_SIGNED_URL_TTL=3600

# Twilio
TWILIO_ACCOUNT_SID=xxx
TWILIO_AUTH_TOKEN=xxx
TWILIO_PHONE_NUMBER=+1xxx

# SMTP
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_USER=xxx
SMTP_PASS=xxx
```

### S3 production setup (visibility, encryption, lifecycle)

| Path | Visibility | Access |
|------|------------|--------|
| `.../customers/{id}/selfies/*` | **Public** | Direct HTTPS (`public-read` ACL) |
| `.../ekyc-photos`, `bank-statements`, `salary-slips`, `esign-documents`, `residence-proofs`, `video-declarations`, `repayments`, `documents`, `signed-agreements` | **Private** | `GET /api/v1/upload/access-url?url=...` (signed URL) |

Apply bucket settings once (versioning, SSE-S3, lifecycle):

```bash
npm run s3:production
npm run s3:cors
```

Policy: `config/storagePolicy.js`. All uploads use **SSE-S3 (AES256)**.

## Production deployment

| Local dev (wipes DB) | Production (keeps data) |
|----------------------|-------------------------|
| `npm run db:rebuild` | `npm run prod:deploy` |

Full guide: **[docs/PRODUCTION_DEPLOYMENT.md](./docs/PRODUCTION_DEPLOYMENT.md)**

**BRE credit decision:** **[docs/BRE_CREDIT_DECISION.md](./docs/BRE_CREDIT_DECISION.md)** · **[docs/INCOME_BUREAU_ELIGIBILITY.md](./docs/INCOME_BUREAU_ELIGIBILITY.md)**

```bash
npm run prod:deploy      # migrations + BRE
npm run prod:deploy:s3   # + S3 versioning, encryption, CORS
npm run pm2:restart
```

## API Documentation

See [API_DOCUMENTATION.md](./API_DOCUMENTATION.md) for complete API reference.

## Project Structure

```
fintech-backend/
├── config/
│   ├── upload.js          # Multer + S3 upload setup
│   ├── database.js        # MySQL connection
│   ├── dotenvConfig.js    # Environment variables
│   └── migrate.js         # Database migrations
├── controllers/
│   ├── adminController.js
│   ├── authController.js
│   ├── documentController.js
│   ├── kycController.js
│   └── loanController.js
├── middleware/
│   ├── authMiddleware.js  # JWT & 2FA verification
│   └── validators.js      # Request validation
├── routes/
│   ├── adminRoutes.js
│   ├── authRoutes.js
│   ├── documentRoutes.js
│   ├── kycRoutes.js
│   ├── loanRoutes.js
│   └── utilityRoutes.js
├── services/
│   ├── externalApiService.js  # DigiLocker, AA, E-Sign
│   └── notificationService.js # SMS & Email
├── utils/
│   ├── helpers.js         # Utility functions
│   └── jwtHelper.js       # Token generation
├── server.js              # Entry point
└── package.json
```

## Application Flow

```
Register → Login → Check Eligibility → eKYC → Selfie → 
Bank Statement → Loan Offer → Residence Proof → 
Reference → Bank Details → E-Sign → Submit → 
Admin Review → Disbursement
```

## Default Admin

After running migrations + `npm run prod:fresh-seed`, a single Super Admin is created:

- **Email:** admin@lendigomicrocare.com
- **Password:** Alok@123

Rotate this password after first production login.- **Mobile:** 9999999999

## API Endpoints Overview

| Module | Base Path | Description |
|--------|-----------|-------------|
| Auth | `/api/v1/auth` | Registration, Login, 2FA |
| Loan | `/api/v1/loan` | Eligibility, Applications |
| KYC | `/api/v1/kyc` | DigiLocker, Selfie |
| Documents | `/api/v1/documents` | Bank Statement, E-Sign |
| Admin | `/api/v1/admin` | Dashboard, Management |
| Credit decision | `/api/v1/credit-decision` | BRE CIBIL+AA + eligibility |
| Utility | `/api/v1/utility` | Pincode, IFSC |

## Database Schema

Run `npm run migrate` to create all tables:

- `users` - Authentication
- `user_profiles` - Eligibility data
- `otps` - OTP storage
- `ekyc_verifications` - KYC records
- `selfie_uploads` - Face verification
- `bank_statements` - Statement analysis
- `loan_applications` - Applications
- `residence_proofs` - Address proofs
- `reference_details` - References
- `disbursal_bank_details` - Bank accounts
- `esign_documents` - E-Sign records
- `disbursements` - Payment tracking
- `repayments` - Repayment records
- `settings` - Configuration

## Security Features

- JWT with refresh tokens
- OTP rate limiting
- Account lockout after failed attempts
- Admin activity logging
- Password hashing (bcrypt)
- Input validation & sanitization
- CORS protection
- Helmet security headers

## License

MIT
