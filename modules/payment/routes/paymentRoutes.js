const express = require('express');
const router = express.Router();
const paymentController = require('../controllers/paymentController');
const { authenticate, adminOnly } = require('../../../middleware/authMiddleware');
const { userLimiter } = require('../../../middleware/rateLimiter');

// Public Easebuzz AutoCollect & EasyCollect callbacks / webhooks (no auth)
router.get('/easebuzz/autocollect/redirect/:transactionId', paymentController.easebuzzMandateRedirect);
router.post('/easebuzz/autocollect/webhook', paymentController.easebuzzAutoCollectWebhook);
router.get('/easebuzz/autocollect/webhook', paymentController.easebuzzAutoCollectWebhook);
router.post('/easebuzz/payment/callback', paymentController.easebuzzPaymentCallback);
router.get('/easebuzz/payment/callback', paymentController.easebuzzPaymentCallback);
router.post('/easebuzz/easycollect/callback', paymentController.easebuzzPaymentCallback);
router.get('/easebuzz/easycollect/callback', paymentController.easebuzzPaymentCallback);

// Public Razorpay webhook (HMAC via rawBody)
router.post('/razorpay/webhook', paymentController.razorpayWebhook);

// Authenticated routes
router.use(authenticate);
router.use(userLimiter);
router.post('/repayment/:applicationId/initiate', paymentController.initiateRepaymentPayment);
router.post('/razorpay/verify', paymentController.verifyRazorpayPayment);
router.get('/transaction/:txnid/status', paymentController.getTransactionStatus);
router.get('/easycollect/status/:txnid', paymentController.getEasycollectLinkStatus);
// Admin collection links only — customers use /repayment/:applicationId/initiate
router.post('/easycollect/create-link', adminOnly, paymentController.createAdminCollectionLink);
router.post('/razorpay/create-link', adminOnly, paymentController.createAdminCollectionLink);

module.exports = router;
