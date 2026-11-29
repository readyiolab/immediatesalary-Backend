const express = require('express');
const router = express.Router();
const kycController = require('../controllers/kycController');
const { authenticate } = require('../../../middleware/authMiddleware');
const { userLimiter } = require('../../../middleware/rateLimiter');
const { uploadSelfie } = require('../../../config/upload');
const { attachUploadUserId } = require('../../../middleware/uploadUserContext');
const { resolveApplicationRef } = require('../../../utils/loan/resolveApplicationRef');

// Accept application_number (e.g. HRGUR122001G36LBG) or legacy numeric id in :applicationId
router.param('applicationId', async (req, res, next, value) => {
  try {
    const id = await resolveApplicationRef(value);
    req.params.applicationId = String(id);
    next();
  } catch {
    return res.status(404).json({ status: 0, message: 'Application not found' });
  }
});

// Public callback/webhook routes
router.get('/digilocker/callback', kycController.digiLockerCallback);
router.post('/digio/webhook', kycController.digioWebhook);
router.post('/digitap/digilocker/webhook', kycController.digitapDigilockerWebhook);
router.post('/digitap/esign/webhook', kycController.digitapEsignWebhook);

// Public Magic Selfie Retake Workflow (Passwordless)
router.get('/selfie/magic-verify', kycController.magicVerifyToken);
router.post('/selfie/magic-upload', uploadSelfie.single('selfie'), kycController.magicUploadSelfie);

// Protected routes (User & Admin)
router.use(authenticate);
router.use(userLimiter);

/**
 * Mount KYC staff actions under /digitap/* (canonical) and /digio/* (legacy alias).
 * Handlers still call Digio until each API slice is swapped to Digitap.
 */
function mountKycVendorRoutes(prefix) {
  router.post(`${prefix}/initiate/:applicationId`, kycController.initiateDigioKYC);
  router.post(`${prefix}/pan/verify/:userId`, kycController.verifyPan);
  router.post(`${prefix}/pan/manual-verify/:userId`, kycController.manualVerifyPan);
  router.post(`${prefix}/bank/verify/:applicationId`, kycController.verifyBankDetails);
  router.post(`${prefix}/bank/manual-verify/:applicationId`, kycController.manualVerifyBank);
  router.put(`${prefix}/bank/update/:applicationId`, kycController.updateDisbursalBankDetails);
  router.post(`${prefix}/facematch/:applicationId`, kycController.faceMatch);
  router.post(`${prefix}/liveness/:applicationId`, kycController.livenessCheck);
  router.post(`${prefix}/employment/verify/:applicationId`, kycController.verifyEmployment);
  router.post(`${prefix}/professional/verify/:applicationId/:idType`, kycController.verifyProfessional);
  router.post(`${prefix}/esign/:applicationId/status`, kycController.checkEsignStatus);
  router.post(`${prefix}/esign/:applicationId`, kycController.initiateEsign);
  // Easebuzz eNACH mandate routes (mounted for all vendors and direct /mandate path)
  router.post(`${prefix}/mandate/manual-verify/:applicationId`, kycController.manualVerifyMandate);
  router.post(`${prefix}/mandate/:applicationId`, kycController.initiateMandate);
  router.post(`${prefix}/mandate/:applicationId/resend`, kycController.resendMandateAuthLink);
  router.get(`${prefix}/mandate/:applicationId/status`, kycController.getMandateStatus);
}

router.post('/mandate/:applicationId', kycController.initiateMandate);
router.get('/mandate/:applicationId/status', kycController.getMandateStatus);
// Customer self-service after e-Mandate failure: change bank → verify → initiateMandate
router.put('/mandate/:applicationId/bank', kycController.customerUpdateBankAfterMandateFailure);
router.post('/mandate/:applicationId/bank/verify', kycController.customerVerifyBankAfterMandateFailure);

mountKycVendorRoutes('/digitap');
mountKycVendorRoutes('/digio');

// Customer self-serve DigiLocker (same service as staff initiate; ownership-checked)
// Registered after vendor mounts; path does not collide with /digitap/initiate/:applicationId
router.post('/digitap/customer-initiate', kycController.customerInitiateDigilockerKYC);

// DigiLocker KYC
router.post('/digilocker/initiate', kycController.initiateDigiLockerKYC);
router.get('/status', kycController.getKYCStatus);

// Selfie
router.post('/selfie/upload', attachUploadUserId, uploadSelfie.single('selfie'), kycController.uploadSelfie);
router.post('/selfie/save', kycController.saveSelfie); // Direct upload save (no multer)
router.get('/selfie/status', kycController.getSelfieStatus);
router.post('/selfie/reject/:applicationId', kycController.rejectSelfie);

module.exports = router;
