const express = require('express');
const router = express.Router();
const documentController = require('../controllers/documentController');
const { authenticate, optionalAuth, verifyLoanOwnership } = require('../../../middleware/authMiddleware');
const { userLimiter } = require('../../../middleware/rateLimiter');
const { attachUploadUserId } = require('../../../middleware/uploadUserContext');
const { uploadBankStatement, uploadResidenceProof } = require('../../../config/upload');
const { residenceProofValidator, referenceValidator, bankDetailsValidator } = require('../validators/documentValidators');

// Document Download/View - requires signed token OR authentication
// Uses optionalAuth to allow both admin sessions and signed URLs
// Security: Validates token signature OR checks user/admin owns the application
router.get('/download/:documentType/:applicationNumber', optionalAuth, documentController.downloadDocument);

// Protected routes
router.use(authenticate);
router.use(userLimiter);

// Bank Statement
router.post('/bank-statement/upload', attachUploadUserId, uploadBankStatement.single('bankStatement'), documentController.uploadBankStatement);
router.get('/bank-statement/status', documentController.getBankStatementStatus);

// Customer Account Aggregator (Digitap) — own application only
router.post('/aa/initiate', documentController.initiateCustomerAa);
router.get('/aa/status', documentController.getCustomerAaStatus);

// Salary Slips
const { uploadDocument } = require('../../../config/upload');
router.post('/salary-slip/upload', attachUploadUserId, uploadDocument.single('salarySlip'), documentController.uploadSalarySlip);
router.get('/salary-slips', documentController.getSalarySlips);

// Residence Proof
router.post('/residence-proof/upload', attachUploadUserId, uploadResidenceProof.array('documents', 2), documentController.uploadResidenceProof);
router.get('/residence-proof', documentController.getResidenceProofs);
router.delete('/residence-proof/:proofId', documentController.deleteResidenceProof);

// Reference Details
router.post('/reference', referenceValidator, documentController.addReference);
router.get('/reference', documentController.getReferences);
router.delete('/reference/:referenceId', documentController.deleteReference);

// Disbursal Bank Details
router.post('/bank-details', bankDetailsValidator, documentController.addDisbursalBankDetails);
router.get('/bank-details', documentController.getDisbursalBankDetails);

// Document Vault
router.get('/vault', documentController.getDocumentVault);

// Download all application documents as ZIP (original bytes; password PDFs unchanged)
router.get('/download-all/:applicationId/jobs/:jobId/file', documentController.downloadDocumentZipJob);
router.get('/download-all/:applicationId/jobs/:jobId', documentController.getDocumentZipJob);
router.get('/download-all/:applicationId', documentController.downloadAllDocuments);

// Sanction Letter Generation (owner or admin)
router.get('/sanction-letter/:applicationId', verifyLoanOwnership, documentController.generateSanctionLetter);

// CAM (Credit Approval Memo) Generation (owner or admin)
router.get('/cam/:applicationId', verifyLoanOwnership, documentController.generateCAM);
// ==========================================
// DIRECT UPLOAD SAVE ROUTES (metadata after client uploads to S3)
// ==========================================
router.post('/bank-statement/save', documentController.saveBankStatement);
router.post('/salary-slip/save', documentController.saveSalarySlip);
router.post('/residence-proof/save', documentController.saveResidenceProof);

module.exports = router;
