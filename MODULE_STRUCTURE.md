# Module-Based Project Structure

This document describes the modular architecture of the fintech-backend project.

## 📁 Directory Structure

```
fintech-backend/
├── modules/                    # All feature modules
│   ├── auth/                  # Authentication module
│   │   ├── controllers/
│   │   │   └── authController.js
│   │   ├── services/
│   │   │   └── authService.js
│   │   ├── routes/
│   │   │   └── authRoutes.js
│   │   └── validators/
│   │       └── authValidators.js
│   ├── loan/                  # Loan management module
│   │   ├── controllers/
│   │   │   └── loanController.js
│   │   ├── services/
│   │   │   └── loanService.js
│   │   ├── routes/
│   │   │   └── loanRoutes.js
│   │   └── validators/
│   │       └── loanValidators.js
│   ├── kyc/                   # KYC verification module
│   │   ├── controllers/
│   │   │   └── kycController.js
│   │   ├── services/
│   │   │   └── kycService.js
│   │   └── routes/
│   │       └── kycRoutes.js
│   ├── document/              # Document management module
│   │   ├── controllers/
│   │   │   └── documentController.js
│   │   ├── services/
│   │   │   └── documentService.js
│   │   ├── routes/
│   │   │   └── documentRoutes.js
│   │   └── validators/
│   │       └── documentValidators.js
│   ├── admin/                # Admin management module
│   │   ├── controllers/
│   │   │   └── adminController.js
│   │   ├── services/
│   │   │   └── adminService.js
│   │   ├── routes/
│   │   │   └── adminRoutes.js
│   │   └── validators/
│   │       └── adminValidators.js
│   └── utility/              # Utility functions module
│       ├── controllers/
│       │   └── utilityController.js
│       ├── services/
│       │   └── utilityService.js
│       └── routes/
│           └── utilityRoutes.js
├── config/                    # Configuration files
│   ├── database.js
│   ├── dotenvConfig.js
│   ├── cloudinary.js
│   └── migrate.js
├── middleware/                # Shared middleware
│   └── authMiddleware.js
├── services/                  # Shared services
│   ├── externalApiService.js
│   └── notificationService.js
├── utils/                     # Utility functions
│   ├── helpers.js
│   └── jwtHelper.js
└── server.js                  # Main server file
```

## 🏗️ Architecture Principles

### 1. **Separation of Concerns**
- **Controllers**: Handle HTTP requests/responses only
- **Services**: Contain all business logic
- **Routes**: Define API endpoints
- **Validators**: Handle input validation

### 2. **Module Independence**
Each module is self-contained with:
- Its own controllers, services, routes, and validators folders
- Clear boundaries and responsibilities
- Minimal dependencies on other modules

### 3. **Folder Organization**
Each module has separate folders for:
- `controllers/` - Request/response handlers
- `services/` - Business logic
- `routes/` - Route definitions
- `validators/` - Input validation rules

### 4. **Shared Resources**
- **Middleware**: Authentication, authorization, rate limiting
- **Services**: External APIs, notifications
- **Utils**: Helper functions, JWT utilities
- **Config**: Database, environment variables

## 📋 Module Details

### Auth Module (`modules/auth/`)
**Purpose**: User authentication and authorization
- Registration with OTP
- Login with OTP
- 2FA setup and verification
- Token refresh
- User profile management

**Files**:
- `controllers/authController.js` - HTTP handlers
- `services/authService.js` - Authentication logic
- `routes/authRoutes.js` - API routes
- `validators/authValidators.js` - Input validation

### Loan Module (`modules/loan/`)
**Purpose**: Loan application and management
- Eligibility checking
- Loan calculation
- Application creation and submission
- Application tracking and progress

**Files**:
- `controllers/loanController.js` - HTTP handlers
- `services/loanService.js` - Loan business logic
- `routes/loanRoutes.js` - API routes
- `validators/loanValidators.js` - Input validation

### KYC Module (`modules/kyc/`)
**Purpose**: Know Your Customer verification
- DigiLocker integration
- Selfie verification
- Manual KYC (for testing)

**Files**:
- `controllers/kycController.js` - HTTP handlers
- `services/kycService.js` - KYC verification logic
- `routes/kycRoutes.js` - API routes

### Document Module (`modules/document/`)
**Purpose**: Document management
- Bank statement upload
- Residence proof upload
- Reference details
- Disbursal bank details
- E-Sign integration

**Files**:
- `controllers/documentController.js` - HTTP handlers
- `services/documentService.js` - Document processing logic
- `routes/documentRoutes.js` - API routes
- `validators/documentValidators.js` - Input validation

### Admin Module (`modules/admin/`)
**Purpose**: Administrative functions
- Dashboard statistics
- User management
- Loan application management
- Disbursement processing
- Activity logs
- Settings management

**Files**:
- `controllers/adminController.js` - HTTP handlers
- `services/adminService.js` - Admin business logic
- `routes/adminRoutes.js` - API routes
- `validators/adminValidators.js` - Input validation

### Utility Module (`modules/utility/`)
**Purpose**: Utility endpoints
- Pincode validation
- IFSC code validation
- Health check

**Files**:
- `controllers/utilityController.js` - HTTP handlers
- `services/utilityService.js` - Utility functions
- `routes/utilityRoutes.js` - API routes

## 🔄 Import Paths

### Within Module
- Controllers import services: `../services/[module]Service.js`
- Routes import controllers: `../controllers/[module]Controller.js`
- Routes import validators: `../validators/[module]Validators.js`
- Services import shared: `../../../config/`, `../../../utils/`, `../../../services/`

### From Root
- Server imports routes: `./modules/[module]/routes/[module]Routes.js`
- Middleware imports: `../../middleware/`
- Shared services: `../../services/`

## ✅ Benefits

1. **Better Organization**: Related code is grouped in separate folders
2. **Easier Maintenance**: Changes are localized to specific module folders
3. **Clearer Dependencies**: Easy to see what each module needs
4. **Scalability**: Easy to add new modules or features
5. **Team Collaboration**: Different developers can work on different modules
6. **Testing**: Each module can be tested independently
7. **Clean Structure**: Separate folders for controllers, services, routes, validators

## 🚀 Usage

All routes are automatically registered in `server.js`:

```javascript
const authRoutes = require('./modules/auth/routes/authRoutes');
const loanRoutes = require('./modules/loan/routes/loanRoutes');
const kycRoutes = require('./modules/kyc/routes/kycRoutes');
const documentRoutes = require('./modules/document/routes/documentRoutes');
const adminRoutes = require('./modules/admin/routes/adminRoutes');
const utilityRoutes = require('./modules/utility/routes/utilityRoutes');

app.use(`${API_VERSION}/auth`, authRoutes);
app.use(`${API_VERSION}/loan`, loanRoutes);
app.use(`${API_VERSION}/kyc`, kycRoutes);
app.use(`${API_VERSION}/documents`, documentRoutes);
app.use(`${API_VERSION}/admin`, adminRoutes);
app.use(`${API_VERSION}/utility`, utilityRoutes);
```

## 📝 Best Practices

1. **Keep controllers thin**: Only handle request/response
2. **Business logic in services**: All processing in service layer
3. **Validate early**: Use validators before controllers
4. **Error handling**: Consistent error responses
5. **Folder structure**: Always use separate folders for controllers, services, routes, validators
6. **Documentation**: Keep this structure document updated


# 1. Install PM2 globally (if not installed)
npm install -g pm2

# 2. Start with PM2 in cluster mode
npm run pm2:start

# 3. Check status
npm run pm2:status

# 4. View logs
npm run pm2:logs

# 5. Auto-start on server reboot
pm2 startup
pm2 save