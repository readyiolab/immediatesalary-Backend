const multer = require('multer');
const s3Service = require('../services/infra/s3Service');
const { resolveUploadUserId } = require('../middleware/uploadUserContext');
const {
  validateMagicBytes,
  sniffVideoMime,
  VIDEO_TYPES,
  VIDEO_EXT_MIME,
  resolveVideoMime,
} = require('./uploadValidation');

const memoryStorage = multer.memoryStorage();

const CATEGORIES = {
  documents: 'documents',
  selfies: 'selfies',
  bankStatements: 'bank-statements',
  residenceProofs: 'residence-proofs',
  esignDocuments: 'esign-documents',
  signedAgreements: 'signed-agreements',
  repayments: 'repayments',
  videoDeclarations: 'video-declarations',
};

class S3MulterStorage {
  constructor(category, uploadOptions = {}) {
    this.category = category;
    this.uploadOptions = uploadOptions;
  }

  _handleFile(req, file, cb) {
    const chunks = [];

    file.stream.on('data', (chunk) => chunks.push(chunk));
    file.stream.on('error', (err) => cb(err));

    file.stream.on('end', async () => {
      try {
        const userId = await resolveUploadUserId(req);
        if (!userId) {
          return cb(new Error('Customer id is required for file upload'));
        }

        const buffer = Buffer.concat(chunks);

        // Correct misleading MIME (e.g. WebM bytes labeled as video/mp4) before put.
        if (this.category === CATEGORIES.videoDeclarations) {
          const sniffed = sniffVideoMime(buffer);
          if (sniffed) {
            file.mimetype = sniffed;
          } else {
            const resolved = resolveVideoMime({
              ...file,
              buffer,
              mimetype: file.mimetype,
            });
            if (resolved) file.mimetype = resolved;
          }
        }

        // Verify file magic bytes match the claimed mimetype
        try {
          validateMagicBytes(buffer, file.mimetype);
        } catch (validationErr) {
          return cb(validationErr);
        }

        const result = await s3Service.uploadBuffer(buffer, {
          userId,
          category: this.category,
          originalName: file.originalname,
          contentType: file.mimetype,
          ...this.uploadOptions,
        });

        cb(null, {
          destination: result.key,
          filename: result.key,
          path: result.url,
          size: buffer.length,
          mimetype: file.mimetype,
          customerId: result.customerId,
        });
      } catch (error) {
        cb(error);
      }
    });
  }

  _removeFile(req, file, cb) {
    if (!file.filename) {
      cb(null);
      return;
    }
    s3Service.deleteObject(file.filename).then(() => cb(null)).catch(cb);
  }
}

function createS3Storage(category, uploadOptions) {
  return new S3MulterStorage(category, uploadOptions);
}

const imageFilter = (req, file, cb) => {
  const allowedTypes = ['image/jpeg', 'image/jpg', 'image/png'];
  if (allowedTypes.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new Error('Only JPG, JPEG, PNG files allowed'), false);
  }
};

const documentFilter = (req, file, cb) => {
  const allowedTypes = ['application/pdf', 'image/jpeg', 'image/jpg', 'image/png'];
  if (allowedTypes.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new Error('Only PDF, JPG, JPEG, PNG files allowed'), false);
  }
};

const pdfFilter = (req, file, cb) => {
  if (file.mimetype === 'application/pdf') {
    cb(null, true);
  } else {
    cb(new Error('Only PDF files allowed'), false);
  }
};

const videoFilter = (req, file, cb) => {
  let mime = (file.mimetype || '').split(';')[0].trim().toLowerCase();
  if (!VIDEO_TYPES.includes(mime)) {
    const resolved = resolveVideoMime(file);
    if (resolved && VIDEO_TYPES.includes(resolved)) {
      mime = resolved;
    } else {
      const name = String(file.originalname || file.name || '').toLowerCase();
      const ext = name.match(/\.[a-z0-9]+$/)?.[0];
      if (ext && VIDEO_EXT_MIME[ext]) mime = VIDEO_EXT_MIME[ext];
    }
  }
  if (VIDEO_TYPES.includes(mime)) {
    file.mimetype = mime;
    cb(null, true);
  } else {
    cb(new Error('Please upload a video file (MP4, WebM, MOV, MPEG, 3GP, AVI, MKV, and similar formats)'), false);
  }
};

const uploadDocument = multer({
  storage: createS3Storage(CATEGORIES.documents),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: documentFilter,
});

const uploadSelfie = multer({
  // No object ACL — many production buckets use "Bucket owner enforced" (ACLs disabled)
  storage: createS3Storage(CATEGORIES.selfies, { acl: 'private' }),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: imageFilter,
});

const uploadBankStatement = multer({
  storage: createS3Storage(CATEGORIES.bankStatements, { acl: 'private' }),
  limits: { fileSize: 35 * 1024 * 1024 },
  fileFilter: pdfFilter,
});

const uploadResidenceProof = multer({
  storage: createS3Storage(CATEGORIES.residenceProofs, { acl: 'private' }),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: documentFilter,
});

const uploadEsignDocument = multer({
  storage: createS3Storage(CATEGORIES.signedAgreements, { acl: 'private' }),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: pdfFilter,
});

const uploadRepayment = multer({
  storage: createS3Storage(CATEGORIES.repayments, { acl: 'private' }),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: documentFilter,
});

const uploadVideo = multer({
  storage: createS3Storage(CATEGORIES.videoDeclarations, { acl: 'private' }),
  limits: { fileSize: 100 * 1024 * 1024 },
  fileFilter: videoFilter,
});

const deleteFromS3 = (keyOrUrl) => s3Service.deleteObject(keyOrUrl);

const getSignedUrl = (keyOrUrl, expiresInSeconds) =>
  s3Service.resolveAccessibleUrl(keyOrUrl, { expiresInSeconds });

const isPrivateStorageUrl = (url) => {
  if (!url || url.includes('cloudinary.com')) return Boolean(url);
  if (!s3Service.isS3Url(url)) return false;
  return s3Service.requiresSignedAccess(url);
};

module.exports = {
  uploadDocument,
  uploadSelfie,
  uploadBankStatement,
  uploadResidenceProof,
  uploadEsignDocument,
  uploadRepayment,
  uploadVideo,
  deleteFromS3,
  getSignedUrl,
  isPrivateStorageUrl,
  CATEGORIES,
  memoryStorage,
};
