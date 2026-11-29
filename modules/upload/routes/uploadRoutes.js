const express = require('express');
const multer = require('multer');
const router = express.Router();
const uploadController = require('../controllers/uploadController');
const { authenticate } = require('../../../middleware/authMiddleware');
const { userLimiter } = require('../../../middleware/rateLimiter');
const { attachUploadUserId } = require('../../../middleware/uploadUserContext');
const { memoryStorage } = require('../../../config/upload');

const uploadMemory = multer({
  storage: memoryStorage,
  limits: { fileSize: 100 * 1024 * 1024 },
});

// All upload routes require authentication
router.use(authenticate);
router.use(userLimiter);

// Browser → backend → S3 (recommended — avoids S3 bucket CORS)
router.post(
  '/file',
  attachUploadUserId,
  uploadMemory.single('file'),
  uploadController.uploadFile
);

// Presigned S3 upload (optional — requires bucket CORS for browser → S3)
router.get('/presign', uploadController.getPresignedUpload);
router.get('/signature', uploadController.getSignature);
router.get('/access-url', uploadController.getAccessUrl);

module.exports = router;
