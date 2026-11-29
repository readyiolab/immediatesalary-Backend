/**
 * Document remarks, other docs, references CRUD, and profile address/alt-mobile for admin.
 */
const db = require('../../../../config/database');
const TABLES = require('../../../../config/tables');
const { resolveApplicationRef } = require('../../../../utils/loan/resolveApplicationRef');
const s3Service = require('../../../../services/infra/s3Service');
const { isStorageObjectShared } = require('../../../../utils/loan/storageSharing');

async function resolveId(applicationRef) {
  const raw = String(applicationRef || '').trim();
  if (/^\d+$/.test(raw)) return Number(raw);
  return resolveApplicationRef(raw);
}

async function loadApplication(applicationRef) {
  const applicationId = await resolveId(applicationRef);
  if (!applicationId) {
    const err = new Error('Application not found');
    err.statusCode = 404;
    throw err;
  }
  const app = await db.select(
    TABLES.LOAN_APPLICATIONS,
    'id, user_id, lead_id, loan_account_number, application_status, esign_status, esign_completed_at',
    'id = ?',
    [applicationId]
  );
  if (!app) {
    const err = new Error('Application not found');
    err.statusCode = 404;
    throw err;
  }
  return app;
}

function assertNotEsignCompleted(app, action = 'modify this case') {
  const s = String(app?.application_status || '').toLowerCase();
  const esignStatus = String(app?.esign_status || '').toLowerCase();
  const mandateStatus = String(app?.mandate_status || '').toLowerCase();
  const isEsignCompleted =
    esignStatus === 'completed' ||
    Boolean(app?.esign_completed_at) ||
    ['esign_completed', 'mandate_pending', 'payment_pending', 'disbursed', 'closed', 'defaulted'].includes(s);
  const isMandateCompleted =
    ['registered', 'completed', 'active', 'success'].includes(mandateStatus) ||
    ['mandate_completed', 'payment_pending', 'disbursed', 'closed', 'defaulted'].includes(s);

  if (isEsignCompleted || isMandateCompleted) {
    const lockReason = isMandateCompleted ? 'e-mandate' : 'e-sign';
    const err = new Error(
      `Cannot ${action}: Customer has completed ${lockReason}. The case is permanently locked against all edits, updates, and deletions.`
    );
    err.statusCode = 403;
    throw err;
  }
}

const REFERENCE_FINISHED_STATUSES = new Set([
  'disbursed',
  'closed',
  'defaulted',
  'rejected',
  'offer_rejected',
]);

function assertReferenceWritable(app, actorRole, action) {
  const role = String(actorRole || '').toLowerCase();
  if (role === 'super_admin' || role === 'org_admin' || role === 'admin') {
    const s = String(app?.application_status || '').toLowerCase();
    if (REFERENCE_FINISHED_STATUSES.has(s)) {
      const err = new Error(
        `Cannot ${action}: the case is already ${s.replace(/_/g, ' ')}. References can be changed only until the loan is disbursed.`
      );
      err.statusCode = 403;
      throw err;
    }
    return;
  }
  assertNotEsignCompleted(app, action);
}

async function listDocumentRemarks(applicationRef) {
  const app = await loadApplication(applicationRef);
  const rows = await db.selectAll(
    TABLES.DOCUMENT_REMARKS,
    'id, loan_application_id, document_category, document_id, remark, admin_id, created_at, updated_at',
    'loan_application_id = ?',
    [app.id],
    'ORDER BY updated_at DESC, id DESC'
  );
  return rows || [];
}

async function upsertDocumentRemark({
  applicationRef,
  documentCategory,
  documentId,
  remark,
  adminId,
  remarkId = null,
}) {
  const app = await loadApplication(applicationRef);
  assertNotEsignCompleted(app, 'save remarks on');
  const text = String(remark || '').trim();
  if (!text) {
    const err = new Error('Remark text is required');
    err.statusCode = 400;
    throw err;
  }
  const category = String(documentCategory || '').trim();
  const docId = Number(documentId);
  if (!category || !Number.isFinite(docId) || docId < 1) {
    const err = new Error('documentCategory and documentId are required');
    err.statusCode = 400;
    throw err;
  }

  if (remarkId) {
    const existing = await db.select(
      TABLES.DOCUMENT_REMARKS,
      'id',
      'id = ? AND loan_application_id = ?',
      [remarkId, app.id]
    );
    if (!existing) {
      const err = new Error('Remark not found');
      err.statusCode = 404;
      throw err;
    }
    await db.update(
      TABLES.DOCUMENT_REMARKS,
      { remark: text, admin_id: adminId || null },
      'id = ?',
      [remarkId]
    );
    return { id: Number(remarkId), updated: true };
  }

  const existing = await db.select(
    TABLES.DOCUMENT_REMARKS,
    'id',
    'loan_application_id = ? AND document_category = ? AND document_id = ?',
    [app.id, category, docId]
  );
  if (existing) {
    await db.update(
      TABLES.DOCUMENT_REMARKS,
      { remark: text, admin_id: adminId || null },
      'id = ?',
      [existing.id]
    );
    return { id: existing.id, updated: true };
  }

  const result = await db.insert(TABLES.DOCUMENT_REMARKS, {
    loan_application_id: app.id,
    document_category: category,
    document_id: docId,
    remark: text,
    admin_id: adminId || null,
  });
  return { id: result.insertId, updated: false };
}

async function deleteDocumentRemark(applicationRef, remarkId) {
  const app = await loadApplication(applicationRef);
  assertNotEsignCompleted(app, 'delete remarks on');
  const existing = await db.select(
    TABLES.DOCUMENT_REMARKS,
    'id',
    'id = ? AND loan_application_id = ?',
    [remarkId, app.id]
  );
  if (!existing) {
    const err = new Error('Remark not found');
    err.statusCode = 404;
    throw err;
  }
  await db.delete(TABLES.DOCUMENT_REMARKS, 'id = ?', [remarkId]);
  return { deleted: true };
}

async function listOtherDocuments(applicationRef) {
  const app = await loadApplication(applicationRef);
  const rows = await db.selectAll(
    TABLES.APPLICATION_OTHER_DOCUMENTS,
    'id, user_id, loan_application_id, document_label, document_url, file_format, uploaded_by, created_at',
    'loan_application_id = ?',
    [app.id],
    'ORDER BY created_at DESC'
  );
  return rows || [];
}

async function uploadOtherDocument({
  applicationRef,
  fileUrl,
  fileFormat,
  documentLabel,
  adminId,
}) {
  const app = await loadApplication(applicationRef);
  assertNotEsignCompleted(app, 'upload documents to');
  if (!fileUrl) {
    const err = new Error('File URL is required');
    err.statusCode = 400;
    throw err;
  }
  const result = await db.insert(TABLES.APPLICATION_OTHER_DOCUMENTS, {
    user_id: app.user_id,
    loan_application_id: app.id,
    document_label: documentLabel || 'Other document',
    document_url: fileUrl,
    file_format: fileFormat || null,
    uploaded_by: adminId || null,
  });
  return {
    id: result.insertId,
    user_id: app.user_id,
    loan_application_id: app.id,
    document_label: documentLabel || 'Other document',
    document_url: fileUrl,
    file_format: fileFormat || null,
    uploaded_by: adminId || null,
    created_at: new Date().toISOString(),
  };
}

async function deleteOtherDocument(applicationRef, documentId) {
  const app = await loadApplication(applicationRef);
  assertNotEsignCompleted(app, 'delete documents from');
  const existing = await db.select(
    TABLES.APPLICATION_OTHER_DOCUMENTS,
    'id, document_url',
    'id = ? AND loan_application_id = ?',
    [documentId, app.id]
  );
  if (!existing) {
    const err = new Error('Document not found');
    err.statusCode = 404;
    throw err;
  }
  await db.delete(TABLES.APPLICATION_OTHER_DOCUMENTS, 'id = ?', [documentId]);

  if (existing.document_url) {
    const shared = await isStorageObjectShared(existing.document_url, {
      table: TABLES.APPLICATION_OTHER_DOCUMENTS,
      excludeId: Number(documentId),
    });
    if (!shared) {
      await s3Service.deleteObject(existing.document_url).catch((err) => {
        console.warn('[deleteOtherDocument] S3 delete warning:', err.message);
      });
    }
  }

  return { deleted: true };
}

async function renameOtherDocument(applicationRef, documentId, documentLabel) {
  const label = String(documentLabel || '').trim();
  if (!label) {
    const err = new Error('Document label is required');
    err.statusCode = 400;
    throw err;
  }
  if (label.length > 255) {
    const err = new Error('Document label must be 255 characters or less');
    err.statusCode = 400;
    throw err;
  }

  const applicationId = await resolveId(applicationRef);
  const row = await db.query(
    `SELECT d.id,
            la.application_status, la.esign_status, la.esign_completed_at, la.mandate_status
     FROM ${TABLES.APPLICATION_OTHER_DOCUMENTS} d
     INNER JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = d.loan_application_id
     WHERE d.id = ? AND d.loan_application_id = ?
     LIMIT 1`,
    [documentId, applicationId]
  );
  if (!row) {
    const err = new Error('Document not found');
    err.statusCode = 404;
    throw err;
  }
  assertNotEsignCompleted(row, 'rename documents on');
  await db.update(
    TABLES.APPLICATION_OTHER_DOCUMENTS,
    { document_label: label },
    'id = ?',
    [documentId]
  );
  return { id: Number(documentId), document_label: label };
}

async function uploadResidenceProofAdmin({
  applicationRef,
  fileUrl,
  fileFormat,
  documentType,
}) {
  const app = await loadApplication(applicationRef);
  const type = String(documentType || 'other').trim() || 'other';
  if (!fileUrl) {
    const err = new Error('File URL is required');
    err.statusCode = 400;
    throw err;
  }
  const result = await db.insert(TABLES.RESIDENCE_PROOFS, {
    user_id: app.user_id,
    loan_application_id: app.id,
    document_type: type,
    document_url: fileUrl,
    file_format: fileFormat || null,
    verification_status: 'pending',
  });
  return { id: result.insertId };
}

async function addApplicationReference(applicationRef, payload, actorRole) {
  const app = await loadApplication(applicationRef);
  assertReferenceWritable(app, actorRole, 'add references to');
  const name = String(payload.reference_name || '').trim();
  const mobileRaw = String(payload.reference_mobile || '').replace(/\D/g, '');
  if (!name || mobileRaw.length !== 10) {
    const err = new Error('Reference name and 10-digit mobile are required');
    err.statusCode = 400;
    throw err;
  }
  const { assertUniqueContactMobile } = require('../../../../utils/identity/contactUniqueness');
  const mobile = await assertUniqueContactMobile(app.user_id, mobileRaw, 'reference');
  const result = await db.insert(TABLES.REFERENCE_DETAILS, {
    user_id: app.user_id,
    loan_application_id: app.id,
    reference_type: payload.reference_type || 'personal',
    reference_name: name,
    reference_mobile: mobile,
    reference_email: payload.reference_email || null,
    relationship: payload.relationship || payload.reference_relationship || null,
    verification_status: 'pending',
  });
  try {
    const {
      autoVerifyMatchingReferences,
      recomputeCustomerReferenceStatus,
    } = require('../../../loan/services/application/reloanCarryForwardService');
    if (await autoVerifyMatchingReferences(app.user_id, app.id)) {
      await recomputeCustomerReferenceStatus(app.user_id, app.id);
    }
  } catch (err) {
    console.error('[addApplicationReference] Reference auto-verify failed:', err.message);
  }
  return { id: result.insertId };
}

async function updateApplicationReference(applicationRef, referenceId, payload, actorRole) {
  const app = await loadApplication(applicationRef);
  assertReferenceWritable(app, actorRole, 'edit references on');
  const existing = await db.select(
    TABLES.REFERENCE_DETAILS,
    'id',
    'id = ? AND (loan_application_id = ? OR user_id = ?)',
    [referenceId, app.id, app.user_id]
  );
  if (!existing) {
    const err = new Error('Reference not found');
    err.statusCode = 404;
    throw err;
  }
  const updates = {};
  if (payload.reference_name != null) updates.reference_name = String(payload.reference_name).trim();
  if (payload.reference_mobile != null) {
    const { assertUniqueContactMobile } = require('../../../../utils/identity/contactUniqueness');
    updates.reference_mobile = await assertUniqueContactMobile(
      app.user_id,
      payload.reference_mobile,
      'reference',
      { excludeReferenceId: referenceId }
    );
  }
  if (payload.reference_email != null) updates.reference_email = payload.reference_email || null;
  if (payload.relationship != null || payload.reference_relationship != null) {
    updates.relationship = payload.relationship || payload.reference_relationship || null;
  }
  if (payload.reference_type != null) updates.reference_type = payload.reference_type;
  if (Object.keys(updates).length === 0) {
    const err = new Error('No fields to update');
    err.statusCode = 400;
    throw err;
  }
  await db.update(TABLES.REFERENCE_DETAILS, updates, 'id = ?', [referenceId]);
  return { id: Number(referenceId), updated: true };
}

async function deleteApplicationReference(applicationRef, referenceId, actorRole) {
  const app = await loadApplication(applicationRef);
  assertReferenceWritable(app, actorRole, 'delete references from');
  const existing = await db.select(
    TABLES.REFERENCE_DETAILS,
    'id',
    'id = ? AND (loan_application_id = ? OR user_id = ?)',
    [referenceId, app.id, app.user_id]
  );
  if (!existing) {
    const err = new Error('Reference not found');
    err.statusCode = 404;
    throw err;
  }
  await db.delete(TABLES.REFERENCE_DETAILS, 'id = ?', [referenceId]);
  return { deleted: true };
}

async function lookupReferenceMobileName(applicationRef, referenceId) {
  const { getDbTimestamp } = require('../../../../utils/common/helpers');
  const { lookupMobileName } = require('../../../../services/kyc/digitapMobileNameService');
  const app = await loadApplication(applicationRef);
  const existing = await db.select(
    TABLES.REFERENCE_DETAILS,
    'id, reference_name, reference_mobile',
    'id = ? AND (loan_application_id = ? OR user_id = ?)',
    [referenceId, app.id, app.user_id]
  );
  if (!existing) {
    const err = new Error('Reference not found');
    err.statusCode = 404;
    throw err;
  }

  const lookedUp = await lookupMobileName({
    clientRefNum: `ref-${existing.id}-${Date.now()}`,
    mobile: existing.reference_mobile,
    name: existing.reference_name,
  });

  const stored = {
    mobile_linked_name: lookedUp.mobile_linked_name,
    name_match: lookedUp.name_match == null ? null : lookedUp.name_match ? 1 : 0,
    name_match_score:
      lookedUp.name_match_score == null || Number.isNaN(Number(lookedUp.name_match_score))
        ? null
        : Number(lookedUp.name_match_score),
    name_lookup_message: lookedUp.message,
    name_lookup_at: getDbTimestamp(),
  };
  await db.update(TABLES.REFERENCE_DETAILS, stored, 'id = ?', [existing.id]);
  return {
    id: Number(existing.id),
    ...stored,
    found: lookedUp.found,
  };
}

async function updateApplicantProfile(applicationRef, payload) {
  const app = await loadApplication(applicationRef);
  assertNotEsignCompleted(app, 'update profile details for');
  const updates = {};

  if (payload.current_address !== undefined) {
    updates.current_address = payload.current_address ? String(payload.current_address).trim() : null;
  }
  if (payload.office_address !== undefined) {
    updates.office_address = payload.office_address ? String(payload.office_address).trim() : null;
  }
  if (payload.address !== undefined) {
    updates.address = payload.address ? String(payload.address).trim() : null;
  }
  if (payload.city !== undefined) updates.city = payload.city ? String(payload.city).trim() : null;
  if (payload.state !== undefined) updates.state = payload.state ? String(payload.state).trim() : null;
  if (payload.pincode !== undefined) {
    updates.pincode = payload.pincode ? String(payload.pincode).replace(/\D/g, '').slice(0, 6) : null;
  }
  if (payload.alternate_mobile !== undefined) {
    const { assertUniqueContactMobile } = require('../../../../utils/identity/contactUniqueness');
    const alt = payload.alternate_mobile ? String(payload.alternate_mobile).replace(/\D/g, '') : '';
    if (!alt) {
      updates.alternate_mobile = null;
    } else {
      updates.alternate_mobile = await assertUniqueContactMobile(app.user_id, alt, 'alternate', {
        allowEmpty: true,
      });
    }
  }
  if (payload.personal_email !== undefined || payload.email !== undefined) {
    const emailRaw = payload.personal_email !== undefined ? payload.personal_email : payload.email;
    const email = emailRaw ? String(emailRaw).trim().toLowerCase() : '';
    if (email) {
      const { assertPersonalEmailAvailableForUser } = require('../../../../utils/identity/emailOwnership');
      await assertPersonalEmailAvailableForUser(app.user_id, email);
      updates.personal_email = email;
    } else {
      updates.personal_email = null;
    }
  }
  if (payload.clear_current_address === true) {
    updates.current_address = null;
  }
  if (payload.clear_office_address === true) {
    updates.office_address = null;
  }

  // Guard: never accept admin mobile / primary mobile overwrite via this endpoint
  if (payload.mobile !== undefined || payload.primary_mobile !== undefined || payload.admin_mobile !== undefined) {
    const err = new Error('Primary mobile cannot be changed via applicant profile. Use the dedicated customer mobile flow.');
    err.statusCode = 400;
    throw err;
  }

  if (Object.keys(updates).length === 0) {
    const err = new Error('No profile fields to update');
    err.statusCode = 400;
    throw err;
  }

  const existing = await db.select(TABLES.USER_PROFILES, 'user_id', 'user_id = ?', [app.user_id]);
  if (existing) {
    await db.update(TABLES.USER_PROFILES, updates, 'user_id = ?', [app.user_id]);
  } else {
    await db.insert(TABLES.USER_PROFILES, { user_id: app.user_id, ...updates });
  }

  return { updated: true, fields: Object.keys(updates) };
}

/**
 * Dedicated CM/admin flow to set login primary mobile (DigiLocker / KYC read tbl_users.mobile).
 * Does not go through applicant-profile (which rejects primary mobile).
 */
async function updatePrimaryMobile(applicationRef, mobileRaw, { adminId = null, ipAddress = null } = {}) {
  const { assertMobileAvailable, normalizeMobile } = require('../../../../utils/identity/emailOwnership');
  const {
    getOwnContactMobiles,
    getOwnReferenceMobiles,
    isValidIndianMobile,
    normalizeIndianMobile,
  } = require('../../../../utils/identity/contactUniqueness');
  const { logAdminActivity } = require('../shared/shared');

  const app = await loadApplication(applicationRef);
  assertNotEsignCompleted(app, 'change mobile number for');
  const normalized = normalizeMobile(mobileRaw) || normalizeIndianMobile(mobileRaw);
  if (!normalized || !isValidIndianMobile(normalized)) {
    const err = new Error('Enter a valid 10-digit mobile number starting with 6-9');
    err.statusCode = 400;
    throw err;
  }

  await assertMobileAvailable(normalized, { excludeUserId: app.user_id });

  const own = await getOwnContactMobiles(app.user_id);
  if (own.alternate && own.alternate === normalized) {
    const err = new Error('This number is already used as the alternate mobile. Use a different number.');
    err.statusCode = 400;
    throw err;
  }
  const refs = await getOwnReferenceMobiles(app.user_id);
  if (refs.includes(normalized)) {
    const err = new Error('This number is already used as a reference. Use a different number.');
    err.statusCode = 400;
    throw err;
  }

  const userRow = await db.select(TABLES.USERS, 'id, mobile, is_mobile_verified', 'id = ?', [app.user_id]);
  if (!userRow) {
    const err = new Error('Customer account not found');
    err.statusCode = 404;
    throw err;
  }

  const oldMobile = userRow.mobile || null;
  if (normalizeIndianMobile(oldMobile) === normalized && Number(userRow.is_mobile_verified) === 1) {
    const profile = await db.select(TABLES.USER_PROFILES, 'mobile', 'user_id = ?', [app.user_id]);
    if (normalizeIndianMobile(profile?.mobile) === normalized) {
      return {
        mobile: normalized,
        is_mobile_verified: 1,
        unchanged: true,
      };
    }
  }

  await db.update(
    TABLES.USERS,
    { mobile: normalized, is_mobile_verified: 1 },
    'id = ?',
    [app.user_id]
  );

  const existingProfile = await db.select(TABLES.USER_PROFILES, 'user_id', 'user_id = ?', [app.user_id]);
  if (existingProfile) {
    await db.update(TABLES.USER_PROFILES, { mobile: normalized }, 'user_id = ?', [app.user_id]);
  } else {
    await db.insert(TABLES.USER_PROFILES, { user_id: app.user_id, mobile: normalized });
  }

  if (adminId) {
    await logAdminActivity(
      adminId,
      'UPDATE_PRIMARY_MOBILE',
      TABLES.USERS,
      app.user_id,
      app.user_id,
      { mobile: oldMobile, application_id: app.id, lead_id: app.lead_id },
      { mobile: normalized, is_mobile_verified: 1, application_id: app.id, lead_id: app.lead_id },
      ipAddress
    ).catch((e) => console.warn('[updatePrimaryMobile] audit log failed:', e?.message || e));
  }

  return {
    mobile: normalized,
    is_mobile_verified: 1,
    unchanged: false,
  };
}

async function getPermanentAddressFromKyc(userId) {
  const ekyc = await db.query(
    `SELECT aadhaar_address, verification_status
     FROM ${TABLES.EKYC_VERIFICATIONS}
     WHERE user_id = ?
     ORDER BY id DESC LIMIT 1`,
    [userId]
  );
  return ekyc?.aadhaar_address || null;
}

module.exports = {
  listDocumentRemarks,
  upsertDocumentRemark,
  deleteDocumentRemark,
  listOtherDocuments,
  uploadOtherDocument,
  deleteOtherDocument,
  renameOtherDocument,
  uploadResidenceProofAdmin,
  addApplicationReference,
  updateApplicationReference,
  deleteApplicationReference,
  lookupReferenceMobileName,
  updateApplicantProfile,
  updatePrimaryMobile,
  getPermanentAddressFromKyc,
  loadApplication,
};
