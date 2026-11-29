const express = require('express');
const multer = require('multer');
const controller = require('../controllers/videoDeclarationLinkController');
const { ALLOWED_VIDEO_MIME, MAX_VIDEO_BYTES } = require('../services/application/videoDeclarationLinkService');

const router = express.Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_VIDEO_BYTES },
  fileFilter: (req, file, cb) => {
    const mime = String(file.mimetype || '').toLowerCase();
    if (ALLOWED_VIDEO_MIME.has(mime)) cb(null, true);
    else cb(new Error('Only MP4, WebM, or MOV videos are allowed'), false);
  },
});

router.get('/:token', controller.getPublic);
router.post('/:token/upload', upload.single('file'), controller.uploadPublic);
router.post('/:token/submit', controller.submitPublic);

module.exports = router;
