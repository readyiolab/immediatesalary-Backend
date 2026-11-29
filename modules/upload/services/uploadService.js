const s3Service = require('../../../services/infra/s3Service');

const MAX_SIZE_BY_CATEGORY = {
  'bank-statements': 15 * 1024 * 1024,
  'esign-documents': 10 * 1024 * 1024,
  'signed-agreements': 10 * 1024 * 1024,
  'video-declarations': 100 * 1024 * 1024,
  'call-recordings': 20 * 1024 * 1024,
};

const DEFAULT_MAX_SIZE = 10 * 1024 * 1024;

/**
 * Presigned POST scoped to lendigo-microcare/customers/{userId}/{category}/
 */
const generatePresignedUpload = async (userId, category, options = {}) => {
  const maxSizeBytes = MAX_SIZE_BY_CATEGORY[category] || DEFAULT_MAX_SIZE;
  return s3Service.createPresignedPost(userId, category, {
    ...options,
    maxSizeBytes,
  });
};

module.exports = {
  generatePresignedUpload,
  ALLOWED_CATEGORIES: s3Service.ALLOWED_CATEGORIES,
  /** @deprecated */
  ALLOWED_FOLDERS: s3Service.ALLOWED_FOLDERS,
};
