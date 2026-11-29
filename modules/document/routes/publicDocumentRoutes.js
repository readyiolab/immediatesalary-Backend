const express = require('express');
const router = express.Router();
const multer = require('multer');
const documentRequestController = require('../controllers/documentRequestController');

// Memory storage for public uploads — validated and streamed to S3
const storage = multer.memoryStorage();
const upload = multer({
  storage,
  limits: { fileSize: 15 * 1024 * 1024 }, // 15MB max file size
  fileFilter: (req, file, cb) => {
    const allowed = [
      'application/pdf',
      'image/jpeg',
      'image/jpg',
      'image/png',
      'image/webp',
    ];
    if (allowed.includes(String(file.mimetype || '').toLowerCase())) {
      cb(null, true);
    } else {
      cb(new Error('Only PDF, JPG, JPEG, PNG, and WEBP files are allowed'), false);
    }
  },
});

// GET /api/v1/public/document-requests/:token
router.get('/:token', documentRequestController.getPublicRequest);

// POST /api/v1/public/document-requests/:token/upload
router.post(
  '/:token/upload',
  upload.single('file'),
  documentRequestController.uploadPublicDocument
);

// POST /api/v1/public/document-requests/:token/submit
router.post('/:token/submit', documentRequestController.submitPublicDocuments);

module.exports = router;
