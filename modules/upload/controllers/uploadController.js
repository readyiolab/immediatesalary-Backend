const uploadService = require('../services/uploadService');
const s3Service = require('../../../services/infra/s3Service');
const { resolveUploadUserId } = require('../../../middleware/uploadUserContext');
const { successResponse, errorResponse, serverError } = require('../../../utils/common/helpers');

/**
 * GET /upload/presign
 * Query: category (required) OR legacy folder=...
 *        fileName, contentType, targetUserId (admin assisted)
 */
exports.getPresignedUpload = async (req, res) => {
  try {
    const { folder, category: categoryParam, fileName, contentType } = req.query;

    const category =
      categoryParam || s3Service.parseCategoryFromFolderParam(folder);

    if (!category) {
      return errorResponse(
        res,
        'category query parameter is required (e.g. selfies, bank-statements)',
        400
      );
    }

    const userId = await resolveUploadUserId(req);
    if (!userId) {
      return errorResponse(res, 'Could not determine customer for presigned upload', 400);
    }

    const presigned = await uploadService.generatePresignedUpload(userId, category, {
      originalName: fileName || 'upload',
      contentType: contentType || undefined,
    });

    return successResponse(res, 'Presigned upload URL generated', presigned);
  } catch (error) {
    if (error.message.includes('Invalid') || error.message.includes('required')) {
      return errorResponse(res, error.message, 400);
    }
    return serverError(res, error);
  }
};

/** @deprecated Use GET /upload/presign with category= */
exports.getSignature = exports.getPresignedUpload;

/**
 * GET /upload/access-url?url=...&inline=1&contentType=...
 * Fresh signed GET URL for private S3 objects (browser open / img / video).
 * Staff (admin JWT) may re-sign any allowed storage key; customers only their folder.
 */
exports.getAccessUrl = async (req, res) => {
  try {
    const { url: urlParam, key, inline: inlineParam, contentType } = req.query;
    const reference = urlParam || key;
    if (!reference) {
      return errorResponse(res, 'url or key query parameter is required', 400);
    }

    const isAdmin = Boolean(req.user?.isAdmin);
    if (!isAdmin) {
      const userId = await resolveUploadUserId(req);
      if (!userId) {
        return errorResponse(res, 'Could not determine customer for file access', 400);
      }
      if (!s3Service.isLegacyCloudinaryUrl(reference)) {
        s3Service.assertUserCanAccessObject(userId, reference);
      }
    } else if (!s3Service.isLegacyCloudinaryUrl(reference)) {
      const objectKey = s3Service.resolveObjectKey(reference);
      if (!objectKey || !s3Service.isAllowedStorageKey(objectKey)) {
        return errorResponse(res, 'File is not in an allowed storage path', 403);
      }
    }

    if (s3Service.isLegacyCloudinaryUrl(reference)) {
      return successResponse(res, 'Access URL generated', { url: reference });
    }

    const category = s3Service.parseCategoryFromStorageKey(
      s3Service.resolveObjectKey(reference) || reference
    );
    const visibility = s3Service.getCategoryVisibility(category);
    const inline =
      inlineParam === '1' ||
      inlineParam === 'true' ||
      String(inlineParam || '').toLowerCase() === 'yes';
    const accessUrl = s3Service.resolveAccessibleUrl(reference, {
      inline,
      contentType: contentType || null,
    });
    const requiresSignature = s3Service.requiresSignedAccess(reference, category);

    return successResponse(res, 'Access URL generated', {
      url: accessUrl,
      visibility,
      requiresSignature,
      category,
    });
  } catch (error) {
    if (
      error.message.includes('Access') ||
      error.message.includes('Invalid') ||
      error.message.includes('required') ||
      error.message.includes('allowed storage')
    ) {
      return errorResponse(res, error.message, 403);
    }
    return serverError(res, error);
  }
};

/**
 * POST /upload/file?category=selfies
 * Browser → API → S3 (no S3 CORS required on the bucket).
 */
exports.uploadFile = async (req, res) => {
  try {
    if (!req.file) {
      return errorResponse(res, 'File is required', 400);
    }

    const category =
      req.query.category || s3Service.parseCategoryFromFolderParam(req.query.folder);

    if (!category) {
      return errorResponse(res, 'category query parameter is required', 400);
    }

    const { validateUploadFile } = require('../../../config/uploadValidation');
    validateUploadFile(category, req.file);

    const userId = req.uploadUserId || (await resolveUploadUserId(req));
    if (!userId) {
      return errorResponse(res, 'Could not determine customer for file upload', 400);
    }

    const result = await s3Service.uploadBuffer(req.file.buffer, {
      userId,
      category,
      originalName: req.file.originalname,
      contentType: req.file.mimetype,
    });

    return successResponse(res, 'File uploaded successfully', {
      url: result.url,
      publicId: result.key,
      key: result.key,
      fileFormat: result.contentType,
      visibility: result.visibility,
      isPublic: result.isPublic,
      requiresSignedAccess: result.requiresSignedAccess,
    });
  } catch (error) {
    if (error.message.includes('verification failed')) {
      return errorResponse(
        res,
        'The file looks damaged or is not a supported format. Please capture or choose the file again.',
        400
      );
    }
    if (
      error.message.includes('Invalid') ||
      error.message.includes('required') ||
      error.message.includes('not allowed') ||
      error.message.includes('exceeds')
    ) {
      return errorResponse(res, error.message, 400);
    }
    return serverError(res, error);
  }
};
