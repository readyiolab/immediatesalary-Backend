const express = require('express');
const { authLimiter } = require('../../../middleware/rateLimiter');
const { cacheMiddleware } = require('../../../middleware/cacheMiddleware');
const controller = require('../controllers/publicRepaymentController');

const router = express.Router();

router.get('/company-payment-info', cacheMiddleware(3600), controller.companyPaymentInfo);
router.post('/pan/lookup', authLimiter, controller.lookupPan);
router.post('/otp/send', authLimiter, controller.sendOtp);
router.post('/otp/verify', authLimiter, controller.verifyOtp);
router.get('/loans', controller.listLoans);
router.post('/pay', controller.pay);
router.get('/receipt/:txnid', controller.receipt);

module.exports = router;
