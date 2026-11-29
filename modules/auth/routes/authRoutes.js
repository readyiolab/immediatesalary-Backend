const express = require('express');
const router = express.Router();
const authController = require('../controllers/authController');
const { authenticate, optionalAuth, otpRateLimiter } = require('../../../middleware/authMiddleware');
const { authLimiter } = require('../../../middleware/rateLimiter');
const { cacheMiddleware } = require('../../../middleware/cacheMiddleware');
const {
  registerValidator,
  loginValidator,
  verifyOTPValidator,
  verify2FAValidator,
  sendMobileVerificationValidator,
  verifyMobileOTPValidator
} = require('../validators/authValidators');

// Public routes
router.get('/check-availability', optionalAuth, authController.checkAvailability);
router.post('/register', authLimiter, otpRateLimiter, registerValidator, authController.register);
router.post('/register/verify', authLimiter, verifyOTPValidator, authController.verifyRegisterOTP);
router.post('/login', authLimiter, otpRateLimiter, loginValidator, authController.login);
router.post('/login/verify', authLimiter, verifyOTPValidator, authController.verifyLoginOTP);
router.post('/otp/resend', authLimiter, otpRateLimiter, authController.resendOTP);
router.post('/token/refresh', authController.refreshToken);

// Protected routes
router.post('/logout', authenticate, authController.logout);
router.get('/me', authenticate, cacheMiddleware(45), authController.getCurrentUser);
router.post('/profile/update', authenticate, authController.updateProfile);

// Personal Email Verification
router.post('/personal-email/verify/send', authenticate, authController.sendPersonalEmailVerificationOTP);
router.post('/personal-email/verify/confirm', authenticate, authController.verifyPersonalEmailOTP);
router.post('/office-email/verify/send', authenticate, authController.sendOfficeEmailVerificationOTP);
router.post('/office-email/verify/confirm', authenticate, authController.verifyOfficeEmailOTP);
router.post('/office-email/verify-api', authenticate, authController.verifyOfficeEmailViaAPI);


// Mobile Verification
router.post('/mobile/verify/send', authenticate, sendMobileVerificationValidator, authController.sendMobileVerificationOTP);
router.post('/mobile/verify/confirm', authenticate, verifyMobileOTPValidator, authController.verifyMobileOTP);

// 2FA routes
router.post('/2fa/setup', authenticate, authController.setup2FA);
router.post('/2fa/verify', authenticate, verify2FAValidator, authController.verify2FA);
router.post('/2fa/disable', authenticate, verify2FAValidator, authController.disable2FA);

// Referral Stats
router.get('/referral/stats', authenticate, cacheMiddleware(300), authController.getReferralStats);

module.exports = router;
