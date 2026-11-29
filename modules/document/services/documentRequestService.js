const crypto = require('crypto');
const db = require('../../../config/database');
const TABLES = require('../../../config/tables');
const s3Service = require('../../../services/infra/s3Service');
const { resolveDisplayUrl } = require('../../../utils/loan/mediaDisplay');
const { isStorageObjectShared } = require('../../../utils/loan/storageSharing');

function formatPhoneForWhatsApp(phone) {
  if (!phone) return null;
  const digits = String(phone).replace(/\D/g, '');
  if (!digits) return null;
  return digits.length === 10 ? `91${digits}` : digits;
}

let tablesEnsured = false;

const STANDARD_DOC_TYPES = {
  pan_card: {
    type: 'pan_card',
    title: 'PAN Card',
    description: 'Clear photo or PDF of your PAN Card with legible name and number.',
  },
  aadhaar_card: {
    type: 'aadhaar_card',
    title: 'Aadhaar Card (Front & Back)',
    description: 'Clear photo or PDF of both front and back sides of Aadhaar Card.',
  },
  bank_statement: {
    type: 'bank_statement',
    title: 'Bank Statement (Latest 3-6 Months)',
    description: 'Official e-statement PDF from netbanking showing salary credits.',
  },
  salary_slip: {
    type: 'salary_slip',
    title: 'Salary Slips (Latest 3 Months)',
    description: 'Official salary pay slips issued by your employer.',
  },
  address_proof: {
    type: 'address_proof',
    title: 'Address / Residence Proof',
    description: 'Recent electricity bill, gas bill, rent agreement, or voter ID.',
  },
  utility_bill: {
    type: 'utility_bill',
    title: 'Electricity / Utility Bill',
    description: 'Recent utility bill (under 2 months old) for current address verification.',
  },
  rent_agreement: {
    type: 'rent_agreement',
    title: 'Rent Agreement',
    description: 'Valid registered rent agreement for your current rented residence.',
  },
  employment_id: {
    type: 'employment_id',
    title: 'Employee ID Card / Offer Letter',
    description: 'Company-issued official employee identity card or joining letter.',
  },
  cheque_leaf: {
    type: 'cheque_leaf',
    title: 'Cancelled Cheque / Bank Passbook',
    description: 'Cancelled cheque showing your name, account number, and IFSC code clearly.',
  },
  other: {
    type: 'other',
    title: 'Additional Document',
    description: 'Other required verification document.',
  },
};

/**
 * Ensures table existence on startup
 */
async function ensureTables() {
  if (tablesEnsured) return;
  try {
    await db.query(`
      CREATE TABLE IF NOT EXISTS \`${TABLES.DOCUMENT_REQUESTS || 'tbl_document_requests'}\` (
        \`id\` INT NOT NULL AUTO_INCREMENT,
        \`user_id\` INT NOT NULL,
        \`loan_application_id\` INT NOT NULL,
        \`request_token\` VARCHAR(64) NOT NULL,
        \`status\` ENUM('pending', 'partially_submitted', 'submitted', 'under_review', 'approved', 'rejected') NOT NULL DEFAULT 'pending',
        \`customer_notes\` TEXT NULL,
        \`admin_notes\` TEXT NULL,
        \`requested_by_admin_id\` INT NULL,
        \`expires_at\` DATETIME NOT NULL,
        \`submitted_at\` DATETIME NULL,
        \`reviewed_by_admin_id\` INT NULL,
        \`reviewed_at\` DATETIME NULL,
        \`created_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`updated_at\` DATETIME NULL ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        UNIQUE KEY \`idx_doc_req_token\` (\`request_token\`),
        KEY \`idx_doc_req_app\` (\`loan_application_id\`),
        KEY \`idx_doc_req_user\` (\`user_id\`),
        KEY \`idx_doc_req_status\` (\`status\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    await db.query(`
      CREATE TABLE IF NOT EXISTS \`${TABLES.DOCUMENT_REQUEST_ITEMS || 'tbl_document_request_items'}\` (
        \`id\` INT NOT NULL AUTO_INCREMENT,
        \`document_request_id\` INT NOT NULL,
        \`document_type\` VARCHAR(64) NOT NULL,
        \`document_title\` VARCHAR(255) NOT NULL,
        \`description\` VARCHAR(500) NULL,
        \`is_required\` TINYINT(1) NOT NULL DEFAULT 1,
        \`status\` ENUM('pending', 'uploaded', 'approved', 'rejected') NOT NULL DEFAULT 'pending',
        \`document_url\` TEXT NULL,
        \`file_name\` VARCHAR(255) NULL,
        \`file_size\` INT NULL,
        \`file_format\` VARCHAR(64) NULL,
        \`uploaded_at\` DATETIME NULL,
        \`rejection_reason\` TEXT NULL,
        \`created_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`updated_at\` DATETIME NULL ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        KEY \`idx_doc_req_items_req\` (\`document_request_id\`),
        KEY \`idx_doc_req_items_type\` (\`document_type\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    tablesEnsured = true;
  } catch (err) {
    console.error('[DocumentRequestService] ensureTables error:', err.message);
  }
}

/**
 * Format date for friendly messages
 */
function formatExpiryDate(date) {
  return new Date(date).toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * Mask customer name for privacy on public page
 */
function maskCustomerName(fullName) {
  if (!fullName) return 'Valued Customer';
  const parts = String(fullName).trim().split(/\s+/);
  if (parts.length === 1) return parts[0];
  return `${parts[0]} ${parts[parts.length - 1].slice(0, 1)}.`;
}

class DocumentRequestService {
  constructor() {
    ensureTables().catch(() => {});
  }

  /**
   * Get supported document type definitions
   */
  getSupportedDocumentTypes() {
    return Object.values(STANDARD_DOC_TYPES);
  }

  /**
   * Create a new document request, generating a unique token and WhatsApp message
   */
  async createDocumentRequest({
    loanApplicationId,
    requestedByAdminId,
    documentTypes = [],
    customDocuments = [],
    customerNotes = '',
    adminNotes = '',
    expiresInHours = 72,
    sendWhatsApp = false,
  }) {
    await ensureTables();

    // 1. Fetch loan application and user context
    const application = await db.query(
      `SELECT la.id, la.user_id, la.lead_id,
              u.mobile, u.email, up.full_name
       FROM ${TABLES.LOAN_APPLICATIONS} la
       JOIN ${TABLES.USERS} u ON u.id = la.user_id
       LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = la.user_id
       WHERE la.id = ?`,
      [loanApplicationId]
    );

    if (!application) {
      const err = new Error('Loan application not found');
      err.statusCode = 404;
      throw err;
    }

    const itemsToCreate = [];

    // Add standard selected documents
    for (const type of documentTypes) {
      const def = STANDARD_DOC_TYPES[type];
      if (def) {
        itemsToCreate.push({
          document_type: def.type,
          document_title: def.title,
          description: def.description,
          is_required: 1,
        });
      }
    }

    // Add any custom documents specified by Credit Manager
    if (Array.isArray(customDocuments)) {
      for (const custom of customDocuments) {
        const title = String(custom.title || '').trim();
        if (title) {
          itemsToCreate.push({
            document_type: 'other',
            document_title: title,
            description: String(custom.description || '').trim() || 'Required verification document',
            is_required: custom.is_required !== false ? 1 : 0,
          });
        }
      }
    }

    if (itemsToCreate.length === 0) {
      const err = new Error('Please select at least one document to request');
      err.statusCode = 400;
      throw err;
    }

    // 2. Generate unique secure token & calculate expiration
    const requestToken = crypto.randomBytes(32).toString('hex');
    const hours = Math.max(1, Math.min(parseInt(expiresInHours, 10) || 72, 720)); // 1h to 30d
    const expiresAt = new Date(Date.now() + hours * 60 * 60 * 1000);

    // 3. Save Document Request record
    const insertResult = await db.insert(TABLES.DOCUMENT_REQUESTS || 'tbl_document_requests', {
      user_id: application.user_id,
      loan_application_id: application.id,
      request_token: requestToken,
      status: 'pending',
      customer_notes: customerNotes ? String(customerNotes).trim() : null,
      admin_notes: adminNotes ? String(adminNotes).trim() : null,
      requested_by_admin_id: requestedByAdminId || null,
      expires_at: expiresAt,
    });

    const requestId = insertResult.insertId;

    // 4. Save items
    const createdItems = [];
    for (const item of itemsToCreate) {
      const itemRes = await db.insert(TABLES.DOCUMENT_REQUEST_ITEMS || 'tbl_document_request_items', {
        document_request_id: requestId,
        document_type: item.document_type,
        document_title: item.document_title,
        description: item.description,
        is_required: item.is_required,
        status: 'pending',
      });
      createdItems.push({
        id: itemRes.insertId,
        ...item,
        status: 'pending',
      });
    }

    // 5. Build public upload link and WhatsApp message
    const frontendUrl = (process.env.FRONTEND_URL || 'https://lendigomicrocare.com').replace(/\/+$/, '');
    const uploadUrl = `${frontendUrl}/upload-docs/${requestToken}`;

    const customerName = application.full_name || 'Customer';
    const leadId = application.lead_id || application.application_number || `LM-${application.id}`;
    const docBullets = createdItems.map((i) => `• ${i.document_title}`).join('\n');
    const noteText = customerNotes ? `\n\n📌 Note from Credit Manager:\n"${customerNotes.trim()}"` : '';

    const messageText =
      `Dear ${customerName},\n\n` +
      `Immediate Salary has requested the following document(s) for your loan application (${leadId}):\n\n` +
      `${docBullets}${noteText}\n\n` +
      `👉 Please upload your documents securely using this link:\n` +
      `${uploadUrl}\n\n` +
      `⏰ Link valid until: ${formatExpiryDate(expiresAt)}\n` +
      `🔒 Uploads are 100% secure and RBI compliant.\n\n` +
      `Team Immediate Salary`;

    const normalizedMobile = formatPhoneForWhatsApp(application.mobile);
    const whatsappUrl = normalizedMobile
      ? `https://api.whatsapp.com/send?phone=${normalizedMobile}&text=${encodeURIComponent(messageText)}`
      : null;

    // Log admin activity log if available
    try {
      if (requestedByAdminId) {
        await db.insert(TABLES.ADMIN_ACTIVITY_LOGS || 'tbl_admin_activity_logs', {
          admin_id: requestedByAdminId,
          action: 'DOCUMENT_REQUEST_CREATED',
          details: JSON.stringify({
            requestId,
            leadId,
            itemsCount: createdItems.length,
            documentTitles: createdItems.map((i) => i.document_title),
          }),
          created_at: new Date(),
        }).catch(() => {});
      }
    } catch {
      /* ignore */
    }

    return {
      requestId,
      requestToken,
      uploadUrl,
      whatsappUrl,
      messageText,
      customerMobile: application.mobile,
      customerName,
      leadId,
      expiresAt,
      items: createdItems,
    };
  }

  /**
   * List all document requests for a specific application
   */
  async listDocumentRequests(loanApplicationId) {
    await ensureTables();

    const requests = await db.queryAll(
      `SELECT r.id, r.user_id, r.loan_application_id, r.request_token, r.status,
              r.customer_notes, r.admin_notes, r.expires_at, r.submitted_at,
              r.reviewed_at, r.created_at,
              a.full_name AS requested_by_name,
              rev.full_name AS reviewed_by_name,
              la.lead_id, u.mobile AS customer_mobile, up.full_name AS customer_name
       FROM ${TABLES.DOCUMENT_REQUESTS || 'tbl_document_requests'} r
       LEFT JOIN ${TABLES.ADMINS || 'tbl_admins'} a ON a.id = r.requested_by_admin_id
       LEFT JOIN ${TABLES.ADMINS || 'tbl_admins'} rev ON rev.id = r.reviewed_by_admin_id
       LEFT JOIN ${TABLES.LOAN_APPLICATIONS || 'tbl_loan_applications'} la ON la.id = r.loan_application_id
       LEFT JOIN ${TABLES.USERS || 'tbl_users'} u ON u.id = r.user_id
       LEFT JOIN ${TABLES.USER_PROFILES || 'tbl_user_profiles'} up ON up.user_id = r.user_id
       WHERE r.loan_application_id = ?
       ORDER BY r.created_at DESC`,
      [loanApplicationId]
    );

    if (!requests || requests.length === 0) return [];

    const requestIds = requests.map((r) => r.id);
    const placeholders = requestIds.map(() => '?').join(',');

    const items = await db.queryAll(
      `SELECT id, document_request_id, document_type, document_title, description,
              is_required, status, document_url, file_name, file_size, file_format,
              uploaded_at, rejection_reason, created_at
       FROM ${TABLES.DOCUMENT_REQUEST_ITEMS || 'tbl_document_request_items'}
       WHERE document_request_id IN (${placeholders})
       ORDER BY id ASC`,
      requestIds
    );

    const itemsByReqId = {};
    for (const item of items) {
      if (!itemsByReqId[item.document_request_id]) {
        itemsByReqId[item.document_request_id] = [];
      }
      const viewUrl = item.document_url
        ? resolveDisplayUrl(item.document_url, {
            category: 'documents',
            inline: true,
            contentType: item.file_format || 'application/pdf',
          })
        : null;

      itemsByReqId[item.document_request_id].push({
        ...item,
        view_url: viewUrl || item.document_url,
      });
    }

    const frontendUrl = (process.env.FRONTEND_URL || 'https://lendigomicrocare.com').replace(/\/+$/, '');

    return requests.map((r) => {
      const uploadUrl = `${frontendUrl}/upload-docs/${r.request_token}`;
      const isExpired = new Date(r.expires_at) < new Date();
      return {
        ...r,
        upload_url: uploadUrl,
        is_expired: isExpired,
        items: itemsByReqId[r.id] || [],
      };
    });
  }

  /**
   * Get public document request details by token (Customer portal view)
   */
  async getPublicRequestByToken(token) {
    await ensureTables();

    const request = await db.query(
      `SELECT r.id, r.user_id, r.loan_application_id, r.request_token, r.status,
              r.customer_notes, r.expires_at, r.submitted_at, r.created_at,
              la.lead_id, up.full_name AS customer_full_name
       FROM ${TABLES.DOCUMENT_REQUESTS || 'tbl_document_requests'} r
       JOIN ${TABLES.LOAN_APPLICATIONS || 'tbl_loan_applications'} la ON la.id = r.loan_application_id
       LEFT JOIN ${TABLES.USER_PROFILES || 'tbl_user_profiles'} up ON up.user_id = r.user_id
       WHERE r.request_token = ?`,
      [token]
    );

    if (!request) {
      const err = new Error('Invalid or expired document upload link');
      err.statusCode = 404;
      err.code = 'INVALID_TOKEN';
      throw err;
    }

    const isExpired = new Date(request.expires_at) < new Date();
    if (isExpired && request.status === 'pending') {
      const err = new Error('This document upload link has expired. Please contact your loan manager to receive a new link.');
      err.statusCode = 410;
      err.code = 'LINK_EXPIRED';
      throw err;
    }

    const items = await db.queryAll(
      `SELECT id, document_type, document_title, description, is_required,
              status, file_name, file_size, file_format, uploaded_at, rejection_reason
       FROM ${TABLES.DOCUMENT_REQUEST_ITEMS || 'tbl_document_request_items'}
       WHERE document_request_id = ?
       ORDER BY id ASC`,
      [request.id]
    );

    return {
      token: request.request_token,
      status: request.status,
      customerName: maskCustomerName(request.customer_full_name),
      leadId: request.lead_id,
      customerNotes: request.customer_notes,
      expiresAt: request.expires_at,
      submittedAt: request.submitted_at,
      isExpired,
      items,
      totalCount: items.length,
      uploadedCount: items.filter((i) => i.status === 'uploaded' || i.status === 'approved').length,
    };
  }

  /**
   * Upload a document for a specific item in the request
   */
  async uploadPublicDocument(token, itemId, file) {
    await ensureTables();

    if (!file || !file.buffer) {
      const err = new Error('No file provided for upload');
      err.statusCode = 400;
      throw err;
    }

    // 1. Verify token and request status
    const request = await db.query(
      `SELECT r.id, r.user_id, r.loan_application_id, r.status, r.expires_at
       FROM ${TABLES.DOCUMENT_REQUESTS || 'tbl_document_requests'} r
       WHERE r.request_token = ?`,
      [token]
    );

    if (!request) {
      const err = new Error('Invalid upload link');
      err.statusCode = 404;
      throw err;
    }

    if (new Date(request.expires_at) < new Date()) {
      const err = new Error('Upload link has expired');
      err.statusCode = 410;
      throw err;
    }

    // 2. Verify item belongs to this request
    const item = await db.query(
      `SELECT id, document_type, document_title, document_url
       FROM ${TABLES.DOCUMENT_REQUEST_ITEMS || 'tbl_document_request_items'}
       WHERE id = ? AND document_request_id = ?`,
      [itemId, request.id]
    );

    if (!item) {
      const err = new Error('Document request item not found');
      err.statusCode = 404;
      throw err;
    }

    // Clean up replaced file from S3 if present and not shared
    if (item.document_url) {
      const shared = await isStorageObjectShared(item.document_url, {
        table: TABLES.DOCUMENT_REQUEST_ITEMS || 'tbl_document_request_items',
        excludeId: itemId,
      });
      if (!shared) {
        await s3Service.deleteObject(item.document_url).catch((err) => {
          console.warn('[DocumentRequest] S3 delete replaced file warning:', err.message);
        });
      }
    }

    // 3. Upload file to S3
    const uploadResult = await s3Service.uploadBuffer(file.buffer, {
      userId: request.user_id,
      category: 'documents',
      originalName: file.originalname,
      contentType: file.mimetype,
    });

    const fileUrl = uploadResult.url || uploadResult.key;

    // 4. Update request item record
    await db.update(
      TABLES.DOCUMENT_REQUEST_ITEMS || 'tbl_document_request_items',
      {
        document_url: fileUrl,
        file_name: file.originalname,
        file_size: file.size,
        file_format: file.mimetype,
        status: 'uploaded',
        uploaded_at: new Date(),
        rejection_reason: null,
      },
      'id = ?',
      [itemId]
    );

    // 5. Also register into tbl_application_other_documents so it is immediately viewable in underwriting
    try {
      await db.insert(TABLES.APPLICATION_OTHER_DOCUMENTS || 'tbl_application_other_documents', {
        user_id: request.user_id,
        loan_application_id: request.loan_application_id,
        document_label: item.document_title,
        document_url: fileUrl,
        file_format: file.mimetype,
        created_at: new Date(),
      });
    } catch (insertErr) {
      console.warn('[DocumentRequest] Could not link into other_documents:', insertErr.message);
    }

    // 6. Check overall request status
    const allItems = await db.queryAll(
      `SELECT status, is_required FROM ${TABLES.DOCUMENT_REQUEST_ITEMS || 'tbl_document_request_items'}
       WHERE document_request_id = ?`,
      [request.id]
    );

    const uploadedCount = allItems.filter((i) => i.status === 'uploaded' || i.status === 'approved').length;
    const allUploaded = allItems.every((i) => i.status === 'uploaded' || i.status === 'approved');

    let nextStatus = request.status;
    if (request.status === 'pending') {
      nextStatus = allUploaded ? 'submitted' : 'partially_submitted';
      await db.update(
        TABLES.DOCUMENT_REQUESTS || 'tbl_document_requests',
        { status: nextStatus },
        'id = ?',
        [request.id]
      );
    }

    return {
      success: true,
      itemId,
      status: 'uploaded',
      fileName: file.originalname,
      fileSize: file.size,
      requestStatus: nextStatus,
      totalCount: allItems.length,
      uploadedCount,
    };
  }

  /**
   * Finalize and submit documents by customer
   */
  async submitCustomerDocuments(token, { customerNotes = '' } = {}) {
    await ensureTables();

    const request = await db.query(
      `SELECT r.id, r.user_id, r.loan_application_id, r.status, r.expires_at, r.customer_notes,
              la.lead_id, up.full_name AS customer_name
       FROM ${TABLES.DOCUMENT_REQUESTS || 'tbl_document_requests'} r
       JOIN ${TABLES.LOAN_APPLICATIONS || 'tbl_loan_applications'} la ON la.id = r.loan_application_id
       LEFT JOIN ${TABLES.USER_PROFILES || 'tbl_user_profiles'} up ON up.user_id = r.user_id
       WHERE r.request_token = ?`,
      [token]
    );

    if (!request) {
      const err = new Error('Invalid upload link');
      err.statusCode = 404;
      throw err;
    }

    const items = await db.queryAll(
      `SELECT id, document_title, is_required, status
       FROM ${TABLES.DOCUMENT_REQUEST_ITEMS || 'tbl_document_request_items'}
       WHERE document_request_id = ?`,
      [request.id]
    );

    const uploadedCount = items.filter((i) => i.status === 'uploaded' || i.status === 'approved').length;
    if (uploadedCount === 0) {
      const err = new Error('Please upload at least one requested document before submitting');
      err.statusCode = 400;
      throw err;
    }

    const now = new Date();
    const finalCustomerNotes = customerNotes && String(customerNotes).trim()
      ? String(customerNotes).trim()
      : (request.customer_notes ? String(request.customer_notes).trim() : null);

    await db.update(
      TABLES.DOCUMENT_REQUESTS || 'tbl_document_requests',
      {
        status: 'submitted',
        submitted_at: now,
        customer_notes: finalCustomerNotes,
      },
      'id = ?',
      [request.id]
    );

    // Notify/audit log
    try {
      await db.insert(TABLES.USER_ACTIVITY || 'tbl_user_activity_logs', {
        user_id: request.user_id,
        activity_type: 'DOCUMENT_REQUEST_SUBMITTED',
        details: JSON.stringify({
          requestId: request.id,
          leadId: request.lead_id,
          uploadedCount,
          totalCount: items.length,
        }),
        created_at: now,
      }).catch(() => {});
    } catch {
      /* ignore */
    }

    return {
      success: true,
      message: 'Documents submitted successfully. Your Credit Manager has been notified.',
      submittedAt: now,
      uploadedCount,
      totalCount: items.length,
    };
  }

  /**
   * Review whole request status (Credit Manager)
   */
  async updateRequestStatus(requestId, adminId, { status, adminNotes }) {
    await ensureTables();

    const allowed = ['under_review', 'approved', 'rejected', 'partially_submitted', 'submitted'];
    if (!allowed.includes(status)) {
      const err = new Error(`Invalid status: ${status}`);
      err.statusCode = 400;
      throw err;
    }

    const updates = {
      status,
      reviewed_by_admin_id: adminId || null,
      reviewed_at: new Date(),
    };
    if (adminNotes !== undefined) {
      updates.admin_notes = adminNotes ? String(adminNotes).trim() : null;
    }

    await db.update(
      TABLES.DOCUMENT_REQUESTS || 'tbl_document_requests',
      updates,
      'id = ?',
      [requestId]
    );

    return { success: true, status };
  }

  /**
   * Review specific item (Credit Manager approves or rejects)
   */
  async updateItemStatus(requestId, itemId, adminId, { status, rejectionReason }) {
    await ensureTables();

    const allowed = ['approved', 'rejected', 'pending'];
    if (!allowed.includes(status)) {
      const err = new Error(`Invalid item status: ${status}`);
      err.statusCode = 400;
      throw err;
    }

    await db.update(
      TABLES.DOCUMENT_REQUEST_ITEMS || 'tbl_document_request_items',
      {
        status,
        rejection_reason: status === 'rejected' ? String(rejectionReason || 'Document rejected').trim() : null,
      },
      'id = ? AND document_request_id = ?',
      [itemId, requestId]
    );

    return { success: true, itemId, status };
  }
}

module.exports = new DocumentRequestService();
