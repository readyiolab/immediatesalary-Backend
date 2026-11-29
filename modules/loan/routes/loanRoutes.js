const express = require('express');
const router = express.Router();
const loanController = require('../controllers/loanController');
const repaymentController = require('../controllers/repaymentController'); // [NEW]
const productRoutes = require('./productRoutes'); // [NEW] Product routes
const offerRoutes = require('./offerRoutes'); // [NEW] Offer routes
const { authenticate, verifyLoanOwnership, adminOnly } = require('../../../middleware/authMiddleware');
const { userLimiter } = require('../../../middleware/rateLimiter');
const { cacheMiddleware, clearCache } = require('../../../middleware/cacheMiddleware');
const { uploadRepayment, uploadVideo } = require('../../../config/upload');
const { attachUploadUserId } = require('../../../middleware/uploadUserContext');
const { eligibilityValidator, loanOfferValidator, paginationValidator } = require('../validators/loanValidators');
const cacheProtection = require('../../../middleware/cacheProtectionMiddleware');

// ==========================================
// PRODUCT ROUTES (Public access for some endpoints)
// ==========================================
router.use('/products', productRoutes);

// ==========================================
// OFFER ROUTES (Include early for admin endpoints)
// ==========================================
router.use('/offers', offerRoutes);

// All other routes require authentication
router.use(authenticate);
router.use(userLimiter);

// Dashboard status
router.get('/dashboard/status', cacheMiddleware(60), loanController.getDashboardStatus);


// Re-application data (for returning users)
router.get('/reapply-data', loanController.getReapplicationData);

// Reloan: fresh Account Aggregator, then automatic submit
router.post('/reloan', loanController.startReloan);
router.get('/reloan/status', loanController.getReloanStatus);

// Eligibility
router.post('/eligibility/check', eligibilityValidator, loanController.checkEligibility);

// Loan settings
router.get('/settings', cacheMiddleware(3600), loanController.getLoanSettings);

// Loan calculator
router.post('/calculate', loanController.calculateLoan);

// Loan applications
router.post('/initialize', loanController.initializeApplication);
router.post('/apply', loanOfferValidator, loanController.createLoanApplication);
router.get('/applications', paginationValidator, cacheMiddleware(60), loanController.getUserLoanApplications);
router.get('/applications/:applicationId', cacheProtection({ bloomNamespace: 'bf:adv:apps', paramName: 'applicationId' }), cacheMiddleware(60), verifyLoanOwnership, loanController.getLoanApplicationDetails);
router.post('/applications/:applicationId/submit', verifyLoanOwnership, loanController.submitLoanApplication);
router.get('/applications/:applicationId/progress', verifyLoanOwnership, loanController.getApplicationProgress);

// Progress without application (for initial steps)
// Progress without application (for initial steps)
// Progress without application (for initial steps)
router.get('/progress', cacheMiddleware(30), loanController.getApplicationProgress);

// Complete a specific step (Generic)
router.post('/step/complete', loanController.completeStep);

// ==========================================
// STRICT LOAN JOURNEY ROUTES (Video Declaration → e-Sign → Disburse)
// ==========================================

// 🔵 Step 1: Customer accepts loan offer → video_declaration_pending
router.post('/applications/:applicationId/accept-offer', verifyLoanOwnership, loanController.acceptLoanOffer);

// 🔵 Step 2: Customer uploads video declaration → video_declaration_submitted
router.post('/applications/:applicationId/video-declaration',
  attachUploadUserId,
  uploadVideo.single('video'),
  verifyLoanOwnership,
  loanController.uploadVideoDeclaration
);

// 📋 Get video declaration status (customer portal)
router.get('/applications/:applicationId/video-declaration/status', cacheMiddleware(30), verifyLoanOwnership, loanController.getVideoDeclarationStatus);

// ==========================================
// REPAYMENT ROUTES
// ==========================================
// Lean loan-id resolver for Repayments page (must be before :applicationId)
router.get('/repayment/active', cacheMiddleware(60), repaymentController.getActiveRepaymentLoan);
router.get('/repayment/:applicationId', cacheMiddleware(60), verifyLoanOwnership, repaymentController.getRepaymentDetails);
router.post('/repayment/:applicationId/submit',
  attachUploadUserId,
  uploadRepayment.single('screenshot'),
  verifyLoanOwnership,
  repaymentController.submitRepayment
);

// Prepayment / Foreclosure calculation
router.post('/repayment/:applicationId/prepayment-calculate', verifyLoanOwnership, repaymentController.calculatePrepayment);

// Company payment info (bank details + UPI for customer repayment)
router.get('/company-payment-info', cacheMiddleware(3600), repaymentController.getCompanyPaymentInfo);

// ==========================================
// ADMIN ANALYTICS ROUTES
// ==========================================
// GET /api/loan/admin/analytics/operations
router.get('/admin/analytics/operations', adminOnly, cacheMiddleware(60), loanController.getOperationsAnalytics);

// GET /api/loan/admin/analytics/portfolio
router.get('/admin/analytics/portfolio', adminOnly, cacheMiddleware(300), loanController.getPortfolioSnapshot);

// GET /api/loan/admin/analytics/portfolio/export
router.get('/admin/analytics/portfolio/export', adminOnly, loanController.exportPortfolioCSV);

module.exports = router;
