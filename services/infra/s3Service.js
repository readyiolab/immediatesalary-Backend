const AWS = require('aws-sdk');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const { withRetry } = require('../../utils/infra/retry');
const {
  awsAccessKey,
  awsSecretKey,
  awsRegion,
  awsBucket,
  awsS3SignedUrlTtl,
  awsS3DisableAcl,
  awsS3PresignSse,
} = require('../../config/dotenvConfig');
const {
  getCategoryAcl,
  getCategoryVisibility,
  parseCategoryFromStorageKey,
  requiresSignedAccess,
  isPublicImageCategory,
} = require('../../config/storagePolicy');

const SSE_ALGORITHM = 'AES256';

/** ACL on PutObject / presigned POST (null = omit; use bucket policy for public selfies) */
function resolveUploadAcl(requestedAcl, category) {
  if (awsS3DisableAcl) return null;
  const acl = requestedAcl || getCategoryAcl(category);
  if (!acl || acl === 'private') return null;
  return acl;
}

const S3_ROOT_PREFIX = process.env.S3_ROOT_PREFIX || 'instant-rupiya';
const CUSTOMERS_PREFIX = `${S3_ROOT_PREFIX}/customers`;
const ALLOWED_ROOT_PREFIXES = ['instant-rupiya', 'lendigo-microcare'];
if (!ALLOWED_ROOT_PREFIXES.includes(S3_ROOT_PREFIX)) {
  ALLOWED_ROOT_PREFIXES.unshift(S3_ROOT_PREFIX);
}
const ROOT_PREFIX_PATTERN = `(?:${ALLOWED_ROOT_PREFIXES.join('|')})`;

/** Document categories under each customer folder */
const ALLOWED_CATEGORIES = [
  'selfies',
  'documents',
  'bank-statements',
  'residence-proofs',
  'esign-documents',
  'repayments',
  'video-declarations',
  'salary-slips',
  'ekyc-photos',
  'digilocker-docs',
  'signed-agreements',
  'bureau-reports',
  'call-recordings',
];

/** @deprecated Use ALLOWED_CATEGORIES — legacy flat paths still accepted for validation */
const ALLOWED_FOLDERS = ALLOWED_CATEGORIES.map(
  (category) => `${S3_ROOT_PREFIX}/${category}`
);

const CONTENT_TYPE_BY_EXT = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.pdf': 'application/pdf',
  '.mp4': 'video/mp4',
  '.m4v': 'video/x-m4v',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.qt': 'video/quicktime',
  '.mpg': 'video/mpeg',
  '.mpeg': 'video/mpeg',
  '.mpe': 'video/mpeg',
  '.m1v': 'video/mpeg',
  '.m2v': 'video/mpeg',
  '.ts': 'video/mp2t',
  '.m2ts': 'video/mp2t',
  '.mts': 'video/mp2t',
  '.3g2': 'video/3gpp2',
  '.avi': 'video/x-msvideo',
  '.mkv': 'video/x-matroska',
  '.wmv': 'video/x-ms-wmv',
  '.asf': 'video/x-ms-asf',
  '.ogv': 'video/ogg',
  '.flv': 'video/x-flv',
  '.mp3': 'audio/mpeg',
  '.mp2': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.m4b': 'audio/mp4',
  '.aac': 'audio/aac',
  '.wav': 'audio/wav',
  '.wave': 'audio/wav',
  '.amr': 'audio/amr',
  '.3gp': 'audio/3gpp',
  '.3gpp': 'audio/3gpp',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.flac': 'audio/flac',
  '.wma': 'audio/x-ms-wma',
  '.aiff': 'audio/aiff',
  '.aif': 'audio/aiff',
  '.caf': 'audio/x-caf',
  '.weba': 'audio/webm',
  '.au': 'audio/basic',
  '.mid': 'audio/midi',
  '.midi': 'audio/midi',
  '.gsm': 'audio/gsm',
};

const LEGACY_FLAT_PREFIX = new RegExp(
  `^${ROOT_PREFIX_PATTERN}/(${ALLOWED_CATEGORIES.join('|')})/`
);

const CUSTOMER_PATH_PREFIX = new RegExp(
  `^${ROOT_PREFIX_PATTERN}/customers/\\d+/(${ALLOWED_CATEGORIES.join('|')})/`
);

const https = require('https');
let s3Client;

function getS3Client() {
  if (!s3Client) {
    if (!awsBucket) {
      throw new Error('AWS S3 is not configured. Set AWS_BUCKET in your environment.');
    }
    const s3Options = {
      region: awsRegion || 'ap-south-1',
      signatureVersion: 'v4',
      maxRetries: 3,
      httpOptions: {
        agent: new https.Agent({
          keepAlive: true,
          maxSockets: 50,
          keepAliveMsecs: 10000,
        }),
      },
    };
    if (awsAccessKey && awsSecretKey) {
      s3Options.accessKeyId = awsAccessKey;
      s3Options.secretAccessKey = awsSecretKey;
    }
    // If awsAccessKey / awsSecretKey are omitted, AWS SDK automatically resolves
    // credentials from the EC2 IAM role (e.g. InstantRupiyaEC2S3Role) via Instance Metadata Service (IMDS).
    s3Client = new AWS.S3(s3Options);
  }
  return s3Client;
}

function sanitizeUserId(userId) {
  const id = String(userId).replace(/[^\d]/g, '');
  if (!id) {
    throw new Error('Valid customer user id is required for storage');
  }
  return id;
}

function normalizeUploadCategoryAlias(category) {
  const raw = String(category || '')
    .replace(/^\/+|\/+$/g, '')
    .split('/')
    .pop();
  // Legacy typos from public video-declaration link path
  if (raw === 'video_declarations' || raw === 'video_declaration') {
    return 'video-declarations';
  }
  return raw;
}

function assertAllowedCategory(category) {
  const normalized = normalizeUploadCategoryAlias(category);

  if (!ALLOWED_CATEGORIES.includes(normalized)) {
    throw new Error(`Invalid upload category: ${category}`);
  }
  return normalized;
}

/**
 * Per-customer folder: lendigo-microcare/customers/{userId}/{category}
 */
function buildCustomerFolder(userId, category) {
  const normalizedCategory = assertAllowedCategory(category);
  const customerId = sanitizeUserId(userId);
  return `${CUSTOMERS_PREFIX}/${customerId}/${normalizedCategory}`;
}

/**
 * Accept category name, legacy flat folder, or full customer path.
 */
function resolveStorageFolder({ userId, category, folder }) {
  if (folder) {
    const normalized = folder.replace(/^\/+|\/+$/g, '');

    if (CUSTOMER_PATH_PREFIX.test(`${normalized}/`)) {
      return normalized;
    }

    if (LEGACY_FLAT_PREFIX.test(`${normalized}/`)) {
      return normalized;
    }

    for (const prefix of ALLOWED_ROOT_PREFIXES) {
      if (normalized.startsWith(`${prefix}/`)) {
        const legacyCategory = normalized.replace(`${prefix}/`, '');
        if (ALLOWED_CATEGORIES.includes(legacyCategory) && userId) {
          return buildCustomerFolder(userId, legacyCategory);
        }
      }
    }

    throw new Error(`Invalid upload folder: ${folder}`);
  }

  if (!userId || !category) {
    throw new Error('userId and category are required for customer storage');
  }

  return buildCustomerFolder(userId, category);
}

function sanitizeFileName(originalName) {
  const base = path.basename(originalName || 'file').replace(/[^\w.\-]/g, '_');
  return base.length > 0 ? base : 'file';
}

function buildObjectKey(folder, originalName) {
  const safeName = sanitizeFileName(originalName);
  const ext = path.extname(safeName).toLowerCase();
  const nameWithoutExt = path.basename(safeName, ext) || 'file';
  return `${folder}/${nameWithoutExt}-${uuidv4()}${ext}`;
}

function getPublicUrl(key) {
  const encodedKey = key.split('/').map(encodeURIComponent).join('/');
  return `https://${awsBucket}.s3.${awsRegion}.amazonaws.com/${encodedKey}`;
}

function isS3Url(url) {
  if (!url || typeof url !== 'string') return false;
  return (
    url.includes('.amazonaws.com/') ||
    url.includes(`s3.${awsRegion}.amazonaws.com`) ||
    (awsBucket && url.includes(awsBucket))
  );
}

function isLegacyCloudinaryUrl(url) {
  return typeof url === 'string' && url.includes('cloudinary.com');
}

function isAllowedStorageKey(key) {
  if (!key) return false;
  const matchesPrefix = ALLOWED_ROOT_PREFIXES.some((prefix) => key.startsWith(`${prefix}/`));
  if (!matchesPrefix) {
    return false;
  }
  return CUSTOMER_PATH_PREFIX.test(`${key}/`) || LEGACY_FLAT_PREFIX.test(`${key}/`);
}

/**
 * Extract S3 object key from a virtual-hosted-style or path-style URL.
 */
function extractKeyFromUrl(url) {
  if (!url) return null;
  if (!isS3Url(url)) return null;

  try {
    const parsed = new URL(url);
    let key = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
    if (key.startsWith(`${awsBucket}/`)) {
      key = key.slice(awsBucket.length + 1);
    }
    return key;
  } catch {
    const marker = '.amazonaws.com/';
    const idx = url.indexOf(marker);
    if (idx === -1) return null;
    return decodeURIComponent(url.slice(idx + marker.length).split('?')[0]);
  }
}

function resolveObjectKey(reference) {
  if (!reference) return null;
  if (reference.includes('://')) {
    return extractKeyFromUrl(reference);
  }
  return reference;
}

function validateOwnedStorageUrl(url) {
  if (!url || typeof url !== 'string') {
    throw new Error('File URL is required');
  }
  if (isLegacyCloudinaryUrl(url)) {
    return url;
  }
  if (!isS3Url(url)) {
    throw new Error('File URL must be hosted on the configured S3 bucket');
  }
  const key = extractKeyFromUrl(url);
  if (!isAllowedStorageKey(key)) {
    throw new Error('File URL is not in an allowed storage path');
  }
  return url;
}

/**
 * Ensure the authenticated customer may read this object (per-customer folder).
 */
function assertUserCanAccessObject(userId, keyOrUrl) {
  if (!userId) {
    throw new Error('User id is required');
  }
  if (isLegacyCloudinaryUrl(keyOrUrl)) {
    return keyOrUrl;
  }

  const key = resolveObjectKey(keyOrUrl);
  if (!key || !isAllowedStorageKey(key)) {
    throw new Error('File is not in an allowed storage path');
  }

  const customerId = sanitizeUserId(userId);
  const matchesOwner = ALLOWED_ROOT_PREFIXES.some((prefix) =>
    key.startsWith(`${prefix}/customers/${customerId}/`)
  );
  if (matchesOwner) {
    return key;
  }

  throw new Error('You do not have access to this file');
}

function parseCategoryFromFolderParam(folderParam) {
  if (!folderParam) return null;
  const normalized = folderParam.replace(/^\/+|\/+$/g, '');
  if (ALLOWED_CATEGORIES.includes(normalized)) {
    return normalized;
  }
  for (const prefix of ALLOWED_ROOT_PREFIXES) {
    if (normalized.startsWith(`${prefix}/`)) {
      const category = normalized.split('/').pop();
      if (ALLOWED_CATEGORIES.includes(category)) {
        return category;
      }
    }
  }
  return null;
}

async function uploadBuffer(buffer, options = {}) {
  const {
    userId,
    category,
    folder,
    originalName = 'file',
    contentType,
    acl = 'private',
    cacheControl = 'public, max-age=31536000',
  } = options;

  const resolvedFolder = resolveStorageFolder({ userId, category, folder });
  const key = buildObjectKey(resolvedFolder, originalName);
  const ext = path.extname(originalName).toLowerCase();
  const resolvedContentType =
    contentType || CONTENT_TYPE_BY_EXT[ext] || 'application/octet-stream';

  const params = {
    Bucket: awsBucket,
    Key: key,
    Body: buffer,
    ContentType: resolvedContentType,
    CacheControl: cacheControl,
    ServerSideEncryption: SSE_ALGORITHM,
  };

  const effectiveAcl = resolveUploadAcl(acl, category);
  if (effectiveAcl) {
    params.ACL = effectiveAcl;
  }

  const uploadOnce = () => getS3Client().upload(params).promise();

  try {
    await withRetry(uploadOnce, { maxAttempts: 3, context: 'S3:Upload' });
  } catch (err) {
    const aclRejected =
      effectiveAcl &&
      (err.code === 'AccessControlListNotSupported' ||
        err.code === 'InvalidRequest' ||
        /ACL/i.test(err.message || '') ||
        /bucket does not allow acls?/i.test(err.message || ''));
    if (aclRejected) {
      delete params.ACL;
      console.warn('[S3] Bucket rejects object ACL — retrying without ACL (use bucket policy for public selfies).');
      await withRetry(uploadOnce, { maxAttempts: 3, context: 'S3:Upload(no-acl)' });
    } else {
      throw err;
    }
  }

  const normalizedCategory = category || parseCategoryFromStorageKey(key);
  const visibility = getCategoryVisibility(normalizedCategory);

  return {
    key,
    url: getPublicUrl(key),
    contentType: resolvedContentType,
    customerId: userId ? sanitizeUserId(userId) : null,
    category: normalizedCategory,
    visibility,
    isPublic: visibility === 'public',
    requiresSignedAccess: visibility !== 'public',
  };
}

async function uploadMulterFile(file, userId, category, options = {}) {
  if (!file || !file.buffer) {
    throw new Error('No file buffer available for upload');
  }
  return uploadBuffer(file.buffer, {
    userId,
    category,
    originalName: file.originalname,
    contentType: file.mimetype,
    ...options,
  });
}

async function uploadBase64Image(base64Data, userId, category, originalName = 'image.jpg') {
  const base64 = base64Data.replace(/^data:image\/\w+;base64,/, '');
  const buffer = Buffer.from(base64, 'base64');
  return uploadBuffer(buffer, {
    userId,
    category,
    originalName,
    contentType: 'image/jpeg',
  });
}

async function deleteObject(keyOrUrl) {
  const key = resolveObjectKey(keyOrUrl);
  if (!key) return { skipped: true };

  if (isLegacyCloudinaryUrl(keyOrUrl) || !isAllowedStorageKey(key)) {
    return { skipped: true, reason: 'legacy_or_external' };
  }

  return withRetry(
    async () => {
      await getS3Client()
        .deleteObject({
          Bucket: awsBucket,
          Key: key,
        })
        .promise();
      return { deleted: true, key };
    },
    { maxAttempts: 3, context: 'S3:Delete' }
  );
}

async function getObjectBuffer(keyOrUrl) {
  const key = resolveObjectKey(keyOrUrl);
  if (!key) {
    throw new Error('Invalid S3 object reference');
  }

  const result = await withRetry(
    () =>
      getS3Client()
        .getObject({
          Bucket: awsBucket,
          Key: key,
        })
        .promise(),
    { maxAttempts: 3, context: 'S3:GetObject' }
  );

  return {
    buffer: Buffer.isBuffer(result.Body) ? result.Body : Buffer.from(result.Body),
    contentType: result.ContentType || 'application/octet-stream',
    contentLength: result.ContentLength,
  };
}

/**
 * Stream an S3 object without buffering the full file in memory.
 * Prefer this for document downloads / large binaries.
 * Note: aws-sdk v2 `.promise()` materialises Body as a Buffer — use createReadStream.
 */
function getObjectStream(keyOrUrl) {
  const key = resolveObjectKey(keyOrUrl);
  if (!key) {
    return Promise.reject(new Error('Invalid S3 object reference'));
  }

  const request = getS3Client().getObject({
    Bucket: awsBucket,
    Key: key,
  });
  const stream = request.createReadStream();

  return new Promise((resolve, reject) => {
    let settled = false;

    request.on('httpHeaders', (statusCode, headers) => {
      if (settled) return;
      if (statusCode >= 400) {
        settled = true;
        stream.destroy();
        reject(Object.assign(new Error(`S3 getObject failed (${statusCode})`), {
          statusCode,
          code: statusCode === 404 ? 'NoSuchKey' : undefined,
        }));
        return;
      }
      settled = true;
      resolve({
        stream,
        contentType: headers['content-type'] || 'application/octet-stream',
        contentLength: headers['content-length']
          ? parseInt(headers['content-length'], 10)
          : undefined,
        etag: headers.etag || headers.ETag || null,
      });
    });

    stream.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

function getSignedDownloadUrl(keyOrUrl, expiresInSeconds = awsS3SignedUrlTtl, options = {}) {
  const key = resolveObjectKey(keyOrUrl);
  if (!key) return keyOrUrl;
  if (isLegacyCloudinaryUrl(keyOrUrl)) return keyOrUrl;

  const params = {
    Bucket: awsBucket,
    Key: key,
    Expires: expiresInSeconds,
  };
  if (options.responseContentDisposition) {
    params.ResponseContentDisposition = options.responseContentDisposition;
  }
  if (options.responseContentType) {
    params.ResponseContentType = options.responseContentType;
  }

  return getS3Client().getSignedUrl('getObject', params);
}

/**
 * Public URL for selfies; signed URL for private KYC / documents.
 */
function resolveAccessibleUrl(keyOrUrl, options = {}) {
  const {
    expiresInSeconds = awsS3SignedUrlTtl,
    category: categoryHint,
    inline = false,
    contentType = null,
  } = options;
  if (!keyOrUrl) return keyOrUrl;
  if (isLegacyCloudinaryUrl(keyOrUrl)) return keyOrUrl;

  const key = resolveObjectKey(keyOrUrl);
  if (!key) return keyOrUrl;

  const category = categoryHint || parseCategoryFromStorageKey(key);
  if (!requiresSignedAccess(key, category)) {
    return getPublicUrl(key);
  }

  const signOptions = {};
  if (inline) {
    signOptions.responseContentDisposition = 'inline';
    const ext = path.extname(String(key).split('?')[0]).toLowerCase();
    const resolvedType =
      contentType || CONTENT_TYPE_BY_EXT[ext] || null;
    if (resolvedType) signOptions.responseContentType = resolvedType;
  }

  return getSignedDownloadUrl(key, expiresInSeconds, signOptions);
}

/**
 * Prefer virtual-hosted URL for browser POST (works better with bucket CORS).
 */
function toVirtualHostedUploadUrl(pathStyleUrl) {
  const virtualHosted = `https://${awsBucket}.s3.${awsRegion}.amazonaws.com`;
  if (!pathStyleUrl || pathStyleUrl.startsWith(virtualHosted)) {
    return virtualHosted;
  }
  if (pathStyleUrl.includes(`amazonaws.com/${awsBucket}`)) {
    return virtualHosted;
  }
  return pathStyleUrl;
}

/**
 * Presigned POST for direct browser → S3 (scoped to one customer folder).
 */
async function createPresignedPost(userId, category, options = {}) {
  const resolvedFolder = buildCustomerFolder(userId, category);
  const {
    expiresInSeconds = 300,
    maxSizeBytes = 10 * 1024 * 1024,
    originalName = 'upload',
    contentType,
    acl = 'private',
  } = options;

  const key = buildObjectKey(resolvedFolder, originalName);
  const ext = path.extname(originalName).toLowerCase();
  const resolvedContentType =
    contentType || CONTENT_TYPE_BY_EXT[ext] || 'application/octet-stream';

  const postFields = {
    key,
    'Content-Type': resolvedContentType,
  };

  const conditions = [
    ['eq', '$key', key],
    ['content-length-range', 1, maxSizeBytes],
    ['eq', '$Content-Type', resolvedContentType],
  ];

  if (awsS3PresignSse) {
    postFields['x-amz-server-side-encryption'] = SSE_ALGORITHM;
    conditions.push(['eq', '$x-amz-server-side-encryption', SSE_ALGORITHM]);
  }

  const effectiveAcl = resolveUploadAcl(acl, category);
  if (effectiveAcl) {
    postFields.acl = effectiveAcl;
    conditions.push(['eq', '$acl', effectiveAcl]);
  }

  const s3 = getS3Client();

  // If using IAM role / instance profile, ensure credentials are loaded from metadata service
  // before synchronous createPresignedPost reads credentials.
  if (s3.config.credentials && !s3.config.credentials.accessKeyId) {
    await new Promise((resolve, reject) => {
      s3.config.credentials.get((err) => {
        if (err) reject(err);
        else resolve();
      });
    });
  }

  const { url, fields } = await new Promise((resolve, reject) => {
    s3.createPresignedPost(
      {
        Bucket: awsBucket,
        Fields: postFields,
        Conditions: conditions,
        Expires: expiresInSeconds,
      },
      (err, data) => {
        if (err) return reject(err);
        resolve(data);
      }
    );
  });

  const uploadUrl = toVirtualHostedUploadUrl(url);

  const visibility = getCategoryVisibility(category);

  return {
    uploadUrl,
    fields,
    key,
    url: getPublicUrl(key),
    folder: resolvedFolder,
    customerId: sanitizeUserId(userId),
    category,
    visibility,
    isPublic: visibility === 'public',
    requiresSignedAccess: visibility !== 'public',
    bucket: awsBucket,
    region: awsRegion,
    contentType: resolvedContentType,
    maxSizeBytes,
    expiresInSeconds,
  };
}

module.exports = {
  ALLOWED_CATEGORIES,
  ALLOWED_FOLDERS,
  S3_ROOT_PREFIX,
  CUSTOMERS_PREFIX,
  buildCustomerFolder,
  parseCategoryFromFolderParam,
  getPublicUrl,
  isS3Url,
  isLegacyCloudinaryUrl,
  isAllowedStorageKey,
  extractKeyFromUrl,
  resolveObjectKey,
  validateOwnedStorageUrl,
  assertUserCanAccessObject,
  uploadBuffer,
  uploadMulterFile,
  uploadBase64Image,
  deleteObject,
  getObjectBuffer,
  getObjectStream,
  getSignedDownloadUrl,
  resolveAccessibleUrl,
  parseCategoryFromStorageKey,
  requiresSignedAccess,
  isPublicImageCategory,
  getCategoryVisibility,
  getCategoryAcl,
  createPresignedPost,
};
