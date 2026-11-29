/**
 * Production S3 visibility policy (single source of truth).
 *
 * PUBLIC  — customer selfie images only (direct HTTPS, no signed URL).
 * PRIVATE — KYC, bank, salary, e-sign, residence proofs, video, repayments, etc.
 */

const PUBLIC_IMAGE_CATEGORIES = new Set([]);

/** All categories that must never be world-readable */
const PRIVATE_DOCUMENT_CATEGORIES = new Set([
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
]);

const CATEGORY_VISIBILITY = {
  selfies: 'private',
  documents: 'private',
  'bank-statements': 'private',
  'residence-proofs': 'private',
  'esign-documents': 'private',
  repayments: 'private',
  'video-declarations': 'private',
  'salary-slips': 'private',
  'ekyc-photos': 'private',
  'digilocker-docs': 'private',
  'signed-agreements': 'private',
  'bureau-reports': 'private',
  'call-recordings': 'private',
};

function normalizeCategory(category) {
  if (!category) return null;
  return String(category).replace(/^\/+|\/+$/g, '').split('/').pop();
}

function isPublicImageCategory(category) {
  return PUBLIC_IMAGE_CATEGORIES.has(normalizeCategory(category));
}

function isPrivateDocumentCategory(category) {
  const normalized = normalizeCategory(category);
  if (!normalized) return true;
  return PRIVATE_DOCUMENT_CATEGORIES.has(normalized) || !isPublicImageCategory(normalized);
}

function getCategoryVisibility(category) {
  const normalized = normalizeCategory(category);
  return CATEGORY_VISIBILITY[normalized] || 'private';
}

/** @deprecated Do not send S3 object ACLs — use bucket policy. Kept for legacy callers. */
function getCategoryAcl(category) {
  return isPublicImageCategory(category) ? 'public-read' : 'private';
}

/**
 * Parse category from object key:
 * lendigo-microcare/customers/{userId}/{category}/file.jpg
 */
function parseCategoryFromStorageKey(key) {
  if (!key || typeof key !== 'string') return null;
  const normalized = key.replace(/^\/+/, '');
  const customerMatch = normalized.match(/(?:^|\/)customers\/\d+\/([^/]+)\//);
  if (customerMatch) return customerMatch[1];
  const legacyMatch = normalized.match(/^lendigo-microcare\/([^/]+)\//);
  if (legacyMatch && CATEGORY_VISIBILITY[legacyMatch[1]]) return legacyMatch[1];
  return null;
}

function requiresSignedAccess(keyOrUrl, categoryHint = null) {
  const category = categoryHint || parseCategoryFromStorageKey(keyOrUrl);
  if (!category) return true;
  return !isPublicImageCategory(category);
}

module.exports = {
  PUBLIC_IMAGE_CATEGORIES,
  PRIVATE_DOCUMENT_CATEGORIES,
  CATEGORY_VISIBILITY,
  normalizeCategory,
  isPublicImageCategory,
  isPrivateDocumentCategory,
  getCategoryVisibility,
  getCategoryAcl,
  parseCategoryFromStorageKey,
  requiresSignedAccess,
};
