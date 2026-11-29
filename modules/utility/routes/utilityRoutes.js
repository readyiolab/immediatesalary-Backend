const express = require('express');
const router = express.Router();
const utilityController = require('../controllers/utilityController');
const { cacheMiddleware } = require('../../../middleware/cacheMiddleware');

// Get pincode details
router.get('/pincode/:pincode', cacheMiddleware(3600), utilityController.getPincodeDetails);

// Validate IFSC code
router.get('/ifsc/:ifsc', cacheMiddleware(3600), utilityController.validateIFSC);

// Verify email deliverability (QuickEmailVerification)
router.post('/verify-email', utilityController.verifyEmail);
router.get('/verify-email', utilityController.verifyEmail);

// Health check
router.get('/health', utilityController.healthCheck);

module.exports = router;
