const s3Service = require('../../services/infra/s3Service');

/**
 * Browser-ready URL for an S3/Cloudinary storage reference (public or signed).
 */
function resolveDisplayUrl(storedUrl, options = {}) {
  if (!storedUrl || typeof storedUrl !== 'string') return null;
  const trimmed = storedUrl.trim();
  if (!trimmed) return null;
  try {
    return s3Service.resolveAccessibleUrl(trimmed, options);
  } catch {
    return trimmed;
  }
}

/** Signed GET that asks S3 to serve the object inline so the browser can stream it. */
function resolveInlineViewUrl(storedUrl, options = {}) {
  return resolveDisplayUrl(storedUrl, { ...options, inline: true });
}

function attachInlineView(row, urlField, category) {
  if (!row || typeof row !== 'object') return row;
  const stored = row[urlField];
  if (!stored) return row;
  const contentType = row.file_format || null;
  const viewUrl = resolveInlineViewUrl(stored, { category, contentType });
  return {
    ...row,
    view_url: viewUrl,
    display_url: viewUrl || row.display_url || null,
  };
}

function enrichSelfieRecord(selfie) {
  if (!selfie) return null;
  const storageUrl = selfie.selfie_url || selfie.url;
  if (!storageUrl) return { ...selfie };

  const displayUrl = resolveDisplayUrl(storageUrl, { category: 'selfies', inline: true });
  return {
    ...selfie,
    selfie_url: displayUrl || storageUrl,
    raw_selfie_url: storageUrl,
    url: displayUrl || storageUrl,
    selfie_display_url: displayUrl || storageUrl,
    display_url: displayUrl || storageUrl,
  };
}

function enrichKycRecord(kyc) {
  if (!kyc) return kyc;
  const storageUrl = kyc.aadhaar_photo_url;
  let next = kyc;

  if (storageUrl) {
    const displayUrl = resolveDisplayUrl(storageUrl, { category: 'ekyc-photos', inline: true });
    next = {
      ...next,
      aadhaar_photo_url: displayUrl || storageUrl,
      raw_aadhaar_photo_url: storageUrl,
      aadhaar_photo_display_url: displayUrl || storageUrl,
    };
  }

  return enrichKycVerificationResponse(next);
}

/**
 * Attach short-lived signed download URLs for DigiLocker docs (e-Aadhaar XML, PAN, etc.).
 * Raw XML stays in S3; DB only holds metadata + these temporary links for admin UI.
 */
function enrichKycVerificationResponse(kyc) {
  if (!kyc?.verification_response) return kyc;

  let parsed = kyc.verification_response;
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return kyc;
    }
  }
  if (!parsed || typeof parsed !== 'object') return kyc;

  const storedDocs = Array.isArray(parsed.storedDocs) ? parsed.storedDocs : [];
  const enrichedDocs = storedDocs.map((doc) => {
    if (!doc || typeof doc !== 'object') return doc;
    const ref = doc.s3Key || doc.s3Url;
    const downloadUrl = ref
      ? resolveDisplayUrl(ref, { category: 'digilocker-docs' })
      : null;
    return {
      ...doc,
      downloadUrl: downloadUrl || doc.s3Url || null,
    };
  });

  return {
    ...kyc,
    verification_response: {
      ...parsed,
      storedDocs: enrichedDocs,
    },
  };
}

/**
 * Browser-streamable signed URL for private media.
 * Video declarations always sign inline + ResponseContentType from object extension
 * so Chrome can play WebM/MP4 even when the stored S3 Content-Type was wrong.
 */
function enrichMediaField(record, storageField, displayField, category) {
  if (!record) return record;
  const storageUrl = record[storageField];
  if (!storageUrl) return record;
  const isVideoDeclaration = category === 'video-declarations';
  const displayUrl = resolveDisplayUrl(storageUrl, {
    category,
    ...(isVideoDeclaration ? { inline: true } : {}),
  });
  return {
    ...record,
    [storageField]: storageUrl,
    [displayField]: displayUrl,
  };
}

function enrichMediaList(records, storageField, displayField, category) {
  if (!Array.isArray(records)) return records;
  return records.map((row) => enrichMediaField(row, storageField, displayField, category));
}

module.exports = {
  resolveDisplayUrl,
  resolveInlineViewUrl,
  attachInlineView,
  enrichSelfieRecord,
  enrichKycRecord,
  enrichKycVerificationResponse,
  enrichMediaField,
  enrichMediaList,
};
