const { db, moment, TABLES, APPLICATION_STATUS, logAdminActivity, sendVideoDeclarationVerifiedEmail, sendVideoDeclarationRejectedEmail, sendEsignCompletedEmail, formatPagination, rabbitmqService, MESSAGE_TYPES } = require('../shared/shared');
const { publicLoanRef } = require('../../../../utils/identity/customerIdentity');
const { enrichMediaField } = require('../../../../utils/loan/mediaDisplay');
const s3Service = require('../../../../services/infra/s3Service');
const { isStorageObjectShared } = require('../../../../utils/loan/storageSharing');

const VIDEO_SORTS = {
  latest: 'vd.uploaded_at DESC',
  oldest: 'vd.uploaded_at ASC',
  name_asc: 'up.full_name ASC, vd.uploaded_at DESC',
  name_desc: 'up.full_name DESC, vd.uploaded_at DESC',
};

let videoStatusSummaryL1 = null;
let videoStatusSummaryTs = 0;
const VIDEO_STATUS_SUMMARY_TTL_MS = 60000;

function invalidateVideoStatusSummary() {
  videoStatusSummaryL1 = null;
  videoStatusSummaryTs = 0;
}

async function getVideoStatusSummary() {
  const now = Date.now();
  if (videoStatusSummaryL1 && now - videoStatusSummaryTs < VIDEO_STATUS_SUMMARY_TTL_MS) {
    return videoStatusSummaryL1;
  }
  const countsResult = await db.queryAll(`
    SELECT vd.status, COUNT(*) as count
    FROM ${TABLES.VIDEO_DECLARATIONS} vd
    GROUP BY vd.status
  `);
  const summary = { total: 0, submitted: 0, verified: 0, rejected: 0 };
  countsResult.forEach(row => {
    summary.total += row.count;
    if (row.status === 'submitted') summary.submitted = row.count;
    else if (row.status === 'verified') summary.verified = row.count;
    else if (row.status === 'rejected') summary.rejected = row.count;
  });
  videoStatusSummaryL1 = summary;
  videoStatusSummaryTs = now;
  return summary;
}

class ExporterClass {

  // =========================
  // Video Declaration Management (Strict Loan Journey)
  // =========================

  /**
   * 🟢🔴 Step 3: Operation Manager Verifies or Rejects Video Declaration
   * 
   * ACCEPT → Move to esign_pending, send verification email
   * REJECT → Must include comment, move to video_declaration_rejected, send rejection email
   */
  async verifyVideoDeclaration(applicationId, action, comment, adminId, ipAddress = null) {
    // Consolidated: fetch application + user + profile in one JOIN (was 3 sequential queries)
    const application = await db.query(`
      SELECT la.id, la.lead_id, la.loan_account_number, la.user_id, la.application_status,
             la.mandate_status, la.video_declaration_url, la.created_at, la.offer_accepted_at,
             u.email, u.mobile, up.full_name, up.personal_email
      FROM ${TABLES.LOAN_APPLICATIONS} la
      JOIN tbl_users u ON la.user_id = u.id
      LEFT JOIN tbl_user_profiles up ON u.id = up.user_id
      WHERE la.id = ?
    `, [applicationId]);
    if (!application) {
      throw new Error('Application not found');
    }

    // Primary path: video_declaration_submitted. Also heal staff-upload cases still on
    // offer_sent / offer_accepted / video_declaration_pending when a video already exists.
    const healStatuses = [
      APPLICATION_STATUS.OFFER_SENT,
      APPLICATION_STATUS.OFFER_ACCEPTED,
      APPLICATION_STATUS.VIDEO_DECLARATION_PENDING,
    ];
    const allowedStatuses = [
      APPLICATION_STATUS.VIDEO_DECLARATION_SUBMITTED,
      ...healStatuses,
    ];

    if (!allowedStatuses.includes(application.application_status)) {
      if ([APPLICATION_STATUS.REJECTED, APPLICATION_STATUS.OFFER_REJECTED, APPLICATION_STATUS.CLOSED].includes(application.application_status)) {
        throw new Error(`This application is in a terminal state (${application.application_status.replace(/_/g, ' ')}) and cannot be modified.`);
      }
      throw new Error(`Cannot verify video. Current status: ${application.application_status}. Application must be in 'video_declaration_submitted' state.`);
    }

    // Get the video declaration record - RELAXED SEARCH (Allow ANY status)
    let videoDeclaration = await db.select(
      TABLES.VIDEO_DECLARATIONS, 'id, status',
      'loan_application_id = ? ORDER BY id DESC LIMIT 1',
      [applicationId]
    );

    // 🔥 FALLBACK: If record is missing but URL exists on application, create it
    if (!videoDeclaration && application.video_declaration_url) {
      console.log(`[AdminService] Auto-creating missing video declaration record for App ID: ${applicationId}`);
      const insertResult = await db.insert(TABLES.VIDEO_DECLARATIONS, {
        loan_application_id: applicationId,
        user_id: application.user_id,
        video_url: application.video_declaration_url,
        status: 'submitted',
        uploaded_at: application.offer_accepted_at || application.created_at || moment().format('YYYY-MM-DD HH:mm:ss')
      });

      videoDeclaration = await db.select(TABLES.VIDEO_DECLARATIONS, 'id, status', 'id = ?', [insertResult.insertId]);
    }

    if (!videoDeclaration) {
      throw new Error('No video declaration found for this application. Even after fallback check, no record or URL was found.');
    }

    // User info already fetched via JOIN above
    const userEmail = application.personal_email || application.email;
    const userName = application.full_name || 'User';

    if (action === 'accept') {
      // ✅ ACCEPT: Move to e-Sign Pending
      await db.update(TABLES.VIDEO_DECLARATIONS, {
        status: 'verified',
        reviewed_by: adminId,
        reviewed_at: moment().format('YYYY-MM-DD HH:mm:ss')
      }, 'id = ?', [videoDeclaration.id]);
      invalidateVideoStatusSummary();

      // Update status:
      // If customer has already signed (esign_completed), move to mandate_pending
      // — unless mandate is already registered (reloan carry-forward) → payment_pending
      // Otherwise move to esign_pending (Waiting for customer sign)
      const mandateAlreadyRegistered =
        String(application.mandate_status || '').toLowerCase() === 'registered';
      let newStatus;
      if (application.application_status === APPLICATION_STATUS.ESIGN_COMPLETED) {
        newStatus = mandateAlreadyRegistered
          ? APPLICATION_STATUS.PAYMENT_PENDING
          : APPLICATION_STATUS.MANDATE_PENDING;
      } else {
        newStatus = APPLICATION_STATUS.ESIGN_PENDING;
      }

      const appUpdate = {
        application_status: newStatus,
        customer_status:
          newStatus === APPLICATION_STATUS.PAYMENT_PENDING
            ? APPLICATION_STATUS.PAYMENT_PENDING
            : newStatus === APPLICATION_STATUS.MANDATE_PENDING
              ? 'esign_completed'
              : 'esign_pending',
        internal_status: newStatus,
        video_verified_at: moment().format('YYYY-MM-DD HH:mm:ss'),
        updated_at: moment().format('YYYY-MM-DD HH:mm:ss'),
      };
      // Heal Offer Sent / pending cases that never recorded offer acceptance
      if (
        healStatuses.includes(application.application_status) &&
        !application.offer_accepted_at
      ) {
        appUpdate.offer_accepted_at = moment().format('YYYY-MM-DD HH:mm:ss');
      }

      await db.update(TABLES.LOAN_APPLICATIONS, appUpdate, 'id = ?', [applicationId]);

      try {
        const statusAuditService = require('../../../loan/services/journey/statusAuditService');
        await statusAuditService.logApplicationStatusChange({
          applicationId,
          previousStatus: application.application_status,
          newStatus,
          adminId,
          reason: 'Video declaration verified',
        });
      } catch (auditErr) {
        console.error('[AdminDocService] Video status audit failed:', auditErr.message);
      }

      if (newStatus === APPLICATION_STATUS.ESIGN_PENDING || newStatus === APPLICATION_STATUS.MANDATE_PENDING) {
        const opsAllocationService = require('../allocation/opsAllocationService');
        await opsAllocationService.assignOpsManagerIfUnassigned(applicationId, adminId).catch((e) =>
          console.error('[OpsAssign] video verify:', e.message)
        );
        await opsAllocationService.autoAssignOpsManagers(adminId).catch((e) =>
          console.error('[OpsAssign] video verify catch-up:', e.message)
        );
      }

      // Send verification email (Queue via RabbitMQ or fallback to sync)
      if (userEmail) {
        const emailQueued = rabbitmqService.publishNotification(MESSAGE_TYPES.VIDEO_VERIFIED, {
          userEmail,
          userName,
          applicationNumber: publicLoanRef(application)
        });

        if (!emailQueued) {
          await sendVideoDeclarationVerifiedEmail(userEmail, userName, publicLoanRef(application)).catch(console.error);
        }
      }

      // Auto-initiate Digitap eSign once video is verified (same in-process pattern as staff Send to sign).
      // Skip when customer already signed (mandate_pending). Staff Send to sign remains fallback on failure.
      if (newStatus === APPLICATION_STATUS.ESIGN_PENDING) {
        const appIdNum = Number(applicationId);
        const esignOptions = { adminId };
        setImmediate(async () => {
          const esignService = require('../../../kyc/services/esignService');
          const socketService = require('../../../../utils/infra/socket');
          try {
            const precheck = await esignService.assertEsignPreconditions(applicationId, esignOptions);
            if (!precheck.ok) {
              console.warn(
                `[AdminDocService] Auto e-Sign blocked for App: ${applicationId} (${precheck.code}): ${precheck.message}`
              );
              if (adminId) {
                socketService.sendToAdmin(adminId, 'ESIGN_INITIATED_ERROR', {
                  applicationId: precheck.applicationId || appIdNum,
                  application_number: precheck.applicationNumber || null,
                  error: precheck.message,
                  code: precheck.code || null,
                });
              }
              socketService.broadcast('APPLICATION_UPDATED', {
                applicationId: precheck.applicationId || appIdNum,
                application_number: precheck.applicationNumber || null,
                type: 'ESIGN_ERROR',
                error: precheck.message,
              });
              return;
            }

            const result = await esignService.initiateEsign(applicationId, esignOptions);
            console.log(`[AdminDocService] Auto e-Sign completed for App: ${applicationId}`);
            const payload = {
              applicationId: result.applicationId || appIdNum,
              application_number: result.applicationNumber || null,
              message: result.alreadySent
                ? 'E-sign already sent — waiting for customer'
                : 'E-Sign request initiated successfully after video verification',
              signingUrl: result.signing_url || result.signingLink,
              alreadySent: Boolean(result.alreadySent),
              requestId: result.requestId || null,
            };
            if (adminId) {
              socketService.sendToAdmin(adminId, 'ESIGN_INITIATED_SUCCESS', payload);
            }
            socketService.broadcast('APPLICATION_UPDATED', {
              applicationId: payload.applicationId,
              application_number: payload.application_number,
              type: 'ESIGN_INITIATED',
              message: payload.message,
            });
          } catch (error) {
            console.error(`[AdminDocService] Auto e-Sign failed for App: ${applicationId}:`, error.message);
            const errPayload = {
              applicationId: appIdNum,
              error: error.message || 'Failed to initiate E-Sign after video verification',
              code: error.code || null,
            };
            if (adminId) {
              socketService.sendToAdmin(adminId, 'ESIGN_INITIATED_ERROR', errPayload);
            }
            socketService.broadcast('APPLICATION_UPDATED', {
              applicationId: errPayload.applicationId,
              type: 'ESIGN_ERROR',
              error: errPayload.error,
            });
          }
        });
      }

      await logAdminActivity(
        adminId,
        'VERIFY_VIDEO_DECLARATION',
        'tbl_video_declarations',
        videoDeclaration.id,
        application.user_id,
        { status: 'submitted' },
        { status: 'verified', action: 'accept' },
        ipAddress
      );

      return {
        success: true,
        status: newStatus,
        message:
          newStatus === APPLICATION_STATUS.PAYMENT_PENDING
            ? 'Video declaration verified. Existing e-mandate registered — moved to payment pending.'
            : newStatus === APPLICATION_STATUS.MANDATE_PENDING
              ? 'Video declaration verified. Application moved to mandate pending.'
              : 'Video declaration verified. Application moved to e-Sign pending; e-Sign initiation started.',
      };

    } else if (action === 'reject') {
      // 🔴 REJECT: Must include comment
      if (!comment || comment.trim() === '') {
        throw new Error('Rejection comment is mandatory. Please provide a reason for rejection.');
      }

      await db.update(TABLES.VIDEO_DECLARATIONS, {
        status: 'rejected',
        rejection_comment: comment.trim(),
        reviewed_by: adminId,
        reviewed_at: moment().format('YYYY-MM-DD HH:mm:ss')
      }, 'id = ?', [videoDeclaration.id]);
      invalidateVideoStatusSummary();

      await db.update(TABLES.LOAN_APPLICATIONS, {
        application_status: APPLICATION_STATUS.VIDEO_DECLARATION_REJECTED,
        customer_status: 'video_declaration_rejected',
        internal_status: 'video_declaration_rejected',
        admin_remarks: comment.trim(), // Update remarks so it shows in the list
        updated_at: moment().format('YYYY-MM-DD HH:mm:ss')
      }, 'id = ?', [applicationId]);

      try {
        const statusAuditService = require('../../../loan/services/journey/statusAuditService');
        await statusAuditService.logApplicationStatusChange({
          applicationId,
          previousStatus: application.application_status,
          newStatus: APPLICATION_STATUS.VIDEO_DECLARATION_REJECTED,
          adminId,
          reason: comment.trim(),
        });
      } catch (auditErr) {
        console.error('[AdminDocService] Video reject status audit failed:', auditErr.message);
      }

      // Send rejection email with comment (Queue via RabbitMQ or fallback to sync)
      if (userEmail) {
        const emailQueued = rabbitmqService.publishNotification(MESSAGE_TYPES.VIDEO_REJECTED, {
          userEmail,
          userName,
          applicationNumber: publicLoanRef(application),
          rejectionComment: comment.trim()
        });

        if (!emailQueued) {
          await sendVideoDeclarationRejectedEmail(userEmail, userName, publicLoanRef(application), comment.trim()).catch(console.error);
        }
      }

      await logAdminActivity(
        adminId,
        'REJECT_VIDEO_DECLARATION',
        'tbl_video_declarations',
        videoDeclaration.id,
        application.user_id,
        { status: 'submitted' },
        { status: 'rejected', action: 'reject', comment: comment.trim() },
        ipAddress
      );

      return {
        success: true,
        status: APPLICATION_STATUS.VIDEO_DECLARATION_REJECTED,
        message: `Video declaration rejected. Reason: ${comment.trim()}`
      };
    } else {
      throw new Error('Invalid action. Must be "accept" or "reject".');
    }
  }

  /**
   * Get all video declarations for admin review
   */
  async getVideoDeclarations(filters) {
    const page = Math.max(1, parseInt(filters.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(filters.limit, 10) || 25));
    const { status = 'submitted', search, sort } = filters;
    const offset = (page - 1) * limit;
    const orderBy = VIDEO_SORTS[sort] || VIDEO_SORTS.latest;

    // Clean search string if it's 'undefined'
    const cleanSearch = (search === 'undefined' || !search) ? null : search;

    let where = '1=1';
    const params = [];

    if (status && status !== 'all') {
      where += ' AND vd.status = ?';
      params.push(status);
    }

    if (cleanSearch) {
      where += ' AND (u.mobile LIKE ? OR up.full_name LIKE ? OR la.lead_id LIKE ? OR la.loan_account_number LIKE ?)';
      params.push(`%${cleanSearch}%`, `%${cleanSearch}%`, `%${cleanSearch}%`, `%${cleanSearch}%`);
    }

    const useCachedSummary = !cleanSearch && (!status || status === 'all');

    const listAndCount = Promise.allSettled([
      db.queryAll(`
        SELECT vd.id, vd.loan_application_id, vd.user_id, vd.video_url, vd.status, vd.uploaded_at, vd.reviewed_by, vd.reviewed_at, vd.rejection_comment,
               la.lead_id, la.loan_account_number, la.application_status, la.approved_amount,
               u.mobile, u.email, up.full_name, up.personal_email,
               a.full_name as reviewed_by_name
        FROM ${TABLES.VIDEO_DECLARATIONS} vd
        JOIN ${TABLES.LOAN_APPLICATIONS} la ON vd.loan_application_id = la.id
        JOIN ${TABLES.USERS} u ON vd.user_id = u.id
        LEFT JOIN ${TABLES.USER_PROFILES} up ON u.id = up.user_id
        LEFT JOIN ${TABLES.ADMINS} a ON vd.reviewed_by = a.id
        WHERE ${where}
        ORDER BY ${orderBy}
        LIMIT ${limit} OFFSET ${offset}
      `, params),
      db.query(`
        SELECT COUNT(*) as total
        FROM ${TABLES.VIDEO_DECLARATIONS} vd
        JOIN ${TABLES.LOAN_APPLICATIONS} la ON vd.loan_application_id = la.id
        JOIN ${TABLES.USERS} u ON vd.user_id = u.id
        LEFT JOIN ${TABLES.USER_PROFILES} up ON u.id = up.user_id
        WHERE ${where}
      `, params)
    ]);

    const summaryPromise = useCachedSummary
      ? getVideoStatusSummary()
      : db.queryAll(`
          SELECT vd.status, COUNT(*) as count
          FROM ${TABLES.VIDEO_DECLARATIONS} vd
          JOIN ${TABLES.LOAN_APPLICATIONS} la ON vd.loan_application_id = la.id
          JOIN ${TABLES.USERS} u ON vd.user_id = u.id
          LEFT JOIN ${TABLES.USER_PROFILES} up ON u.id = up.user_id
          WHERE ${where}
          GROUP BY vd.status
        `, params).then(rows => {
          const summary = { total: 0, submitted: 0, verified: 0, rejected: 0 };
          rows.forEach(row => {
            summary.total += row.count;
            if (row.status === 'submitted') summary.submitted = row.count;
            else if (row.status === 'verified') summary.verified = row.count;
            else if (row.status === 'rejected') summary.rejected = row.count;
          });
          return summary;
        });

    const results = await Promise.allSettled([listAndCount, summaryPromise]);

    const [listCountResult, summaryResult] = results.map(r =>
      r.status === 'fulfilled' ? r.value : null
    );

    const [declarations, totalResult] = listCountResult
      ? listCountResult.map(r => (r.status === 'fulfilled' ? r.value : (Array.isArray(r.reason) ? [] : { total: 0 })))
      : [[], { total: 0 }];

    const summary = summaryResult || { total: 0, submitted: 0, verified: 0, rejected: 0 };
    const rows = (Array.isArray(declarations) ? declarations : []).map((row) => {
      const enriched = enrichMediaField(row, 'video_url', 'video_display_url', 'video-declarations') || row;
      return {
        ...enriched,
        application_number: publicLoanRef(row) || row.lead_id || null,
        video_url: enriched.video_display_url || row.video_url,
      };
    });

    return {
      declarations: rows,
      summary,
      pagination: formatPagination(page, limit, totalResult?.total || 0)
    };
  }

  // =========================
  // E-Sign Management (UPDATED with Strict Journey Rules)
  // =========================
  async completeEsign(applicationId, documentUrls, adminId, ipAddress = null) {
    const application = await db.select(TABLES.LOAN_APPLICATIONS, 'id, lead_id, loan_account_number, user_id, application_status', 'id = ?', [applicationId]);
    if (!application) {
      throw new Error('Application not found');
    }

    // 🔥 STRICT RULE: No e-Sign without video verification
    const videoDeclaration = await db.select(
      TABLES.VIDEO_DECLARATIONS, 'status',
      'loan_application_id = ? ORDER BY id DESC LIMIT 1',
      [applicationId]
    );

    if (!videoDeclaration || videoDeclaration.status !== 'verified') {
      throw new Error('Cannot complete e-Sign: Video declaration must be verified first. No e-Sign without video verification.');
    }

    // 🛡️ READ-ONLY WORKFLOW GUARD
    if ([APPLICATION_STATUS.REJECTED, APPLICATION_STATUS.OFFER_REJECTED, APPLICATION_STATUS.CLOSED].includes(application.application_status)) {
      throw new Error(`This application is in a terminal state (${application.application_status.replace(/_/g, ' ')}) and cannot be modified.`);
    }

    // Only allow e-sign from esign_pending (customer hasn't signed) or mandate_pending (customer signed, video verified)
    const allowedEsignStatuses = [APPLICATION_STATUS.ESIGN_PENDING, APPLICATION_STATUS.MANDATE_PENDING, APPLICATION_STATUS.ESIGN_COMPLETED];
    if (!allowedEsignStatuses.includes(application.application_status)) {
      throw new Error(`Cannot complete e-Sign. Current status: ${application.application_status}. Must be in e-sign wait state.`);
    }

    // Save Documents (use upsert to avoid duplicates if already uploaded via uploadEsignDocument)
    if (documentUrls && documentUrls.length > 0) {
      for (const doc of documentUrls) {
        const existingDoc = await db.select(TABLES.ESIGN_DOCUMENTS, 'id', 'loan_application_id = ? AND document_type = ?', [applicationId, doc.type]);
        if (existingDoc) {
          await db.update(TABLES.ESIGN_DOCUMENTS, {
            document_url: doc.url,
            signed_document_url: doc.url,
            esign_status: 'signed',
            signed_at: moment().format('YYYY-MM-DD HH:mm:ss'),
            file_format: doc.file_format || 'application/pdf' // Ensure file_format is set
          }, 'id = ?', [existingDoc.id]);
        } else {
          await db.insert(TABLES.ESIGN_DOCUMENTS, {
            loan_application_id: applicationId,
            user_id: application.user_id,
            document_type: doc.type,
            document_url: doc.url,
            signed_document_url: doc.url,
            esign_status: 'signed',
            signed_at: moment().format('YYYY-MM-DD HH:mm:ss'),
            file_format: doc.file_format || 'application/pdf' // Ensure file_format is set
          });
        }
      }
    }

    // Assist e-sign must NOT auto-verify bank (F0b). Require penny or dual-control manual verify.
    if (adminId) {
      const bankDetails = await db.select(
        TABLES.DISBURSAL_BANK_DETAILS,
        'id, is_verified, is_manual_verified, penny_drop_status',
        'user_id = ? AND is_primary = 1',
        [application.user_id]
      );
      const bankOk =
        bankDetails &&
        (Number(bankDetails.is_verified) === 1 ||
          Number(bankDetails.is_manual_verified) === 1 ||
          String(bankDetails.penny_drop_status || '').toLowerCase() === 'success');
      if (!bankOk) {
        console.warn(
          `[AdminService] Assist e-sign for App ${applicationId}: bank not penny/manual verified — leaving is_verified unchanged`
        );
      }
    }

    // Mark e-sign completed — do NOT auto-disburse. Ops queues via Disbursal Sheet.
    const previousStatus = application.application_status;
    await db.update(
      TABLES.LOAN_APPLICATIONS,
      {
        application_status: APPLICATION_STATUS.ESIGN_COMPLETED,
        customer_status: APPLICATION_STATUS.ESIGN_COMPLETED,
        esign_status: 'completed',
        esign_completed_at: moment().format('YYYY-MM-DD HH:mm:ss'),
        updated_at: moment().format('YYYY-MM-DD HH:mm:ss'),
      },
      'id = ?',
      [applicationId]
    );

    if (previousStatus !== APPLICATION_STATUS.ESIGN_COMPLETED) {
      try {
        const statusAuditService = require('../../../loan/services/journey/statusAuditService');
        await statusAuditService.logApplicationStatusChange({
          applicationId,
          previousStatus,
          newStatus: APPLICATION_STATUS.ESIGN_COMPLETED,
          adminId,
          reason: 'Admin completed e-sign (disbursal via sheet)',
        });
      } catch (auditErr) {
        console.error('[AdminDocService] Status audit failed:', auditErr.message);
      }
    }

    // Trigger mandate if enabled (non-blocking)
    try {
      const config = require('../../../../config/dotenvConfig');
      const mandateEnabled = config.easebuzzAutoCollectEnabled === true || config.easebuzzAutoCollectMockMode === true;
      if (mandateEnabled) {
        const mandateService = require('../../../kyc/services/mandateService');
        await mandateService.initiateMandateAfterEsign(applicationId, 'NACH');
      }
    } catch (mandateErr) {
      console.error('[AdminDocService] Mandate initiation failed (non-blocking):', mandateErr.message);
    }

    // Send e-Sign Completed email
    const user = await db.select(TABLES.USERS, 'email', 'id = ?', [application.user_id]);
    const profile = await db.select(TABLES.USER_PROFILES, 'full_name, personal_email', 'user_id = ?', [application.user_id]);
    const userEmail = profile?.personal_email || user?.email;
    const userName = profile?.full_name || 'User';

    // Send e-Sign Completed email (Queue via RabbitMQ or fallback to sync)
    if (userEmail) {
      const emailQueued = rabbitmqService.publishNotification(MESSAGE_TYPES.ESIGN_COMPLETED, {
        userEmail,
        userName,
        applicationNumber: publicLoanRef(application)
      });

      if (!emailQueued) {
        await sendEsignCompletedEmail(userEmail, userName, publicLoanRef(application)).catch(console.error);
      }
    }

    await logAdminActivity(
      adminId,
      'COMPLETE_ESIGN',
      'tbl_loan_applications',
      applicationId,
      application.user_id,
      { status: application.application_status },
      { status: APPLICATION_STATUS.ESIGN_COMPLETED, documents: documentUrls },
      ipAddress
    );

    return {
      success: true,
      status: APPLICATION_STATUS.ESIGN_COMPLETED,
      message: 'E-Sign completed. Queue the loan on the Disbursal Sheet after mandate is registered.'
    };
  }

  async uploadSalarySlip(userId, applicationId, fileUrl, monthTag, fileFormat = null, adminId = null) {
    // 🛡️ READ-ONLY WORKFLOW GUARD
    const app = await db.select(TABLES.LOAN_APPLICATIONS, 'application_status', 'id = ?', [applicationId]);
    if (app && [APPLICATION_STATUS.REJECTED, APPLICATION_STATUS.OFFER_REJECTED, APPLICATION_STATUS.CLOSED].includes(app.application_status)) {
      throw new Error(`This application is in a terminal state (${app.application_status.replace(/_/g, ' ')}) and cannot be modified.`);
    }

    // Check if a slip for this month already exists for this application
    const existingSlip = await db.select('tbl_salary_slips', 'id, file_url, cloudinary_public_id', 'loan_application_id = ? AND month_tag = ?', [applicationId, monthTag]);

    if (existingSlip) {
      const oldFileRef = existingSlip.file_url || existingSlip.cloudinary_public_id;
      if (oldFileRef && oldFileRef !== fileUrl) {
        const shared = await isStorageObjectShared(oldFileRef, {
          table: TABLES.SALARY_SLIPS,
          excludeId: existingSlip.id,
        });
        if (!shared) {
          await s3Service.deleteObject(oldFileRef).catch((err) => {
            console.warn('[uploadSalarySlip] S3 delete old file warning:', err.message);
          });
        }
      }

      await db.update('tbl_salary_slips', {
        file_url: fileUrl,
        file_format: fileFormat,
        uploaded_at: moment().format('YYYY-MM-DD HH:mm:ss'),
        verification_status: 'pending',
        uploaded_by: adminId || null,
        source: adminId ? 'admin' : 'user'
      }, 'id = ?', [existingSlip.id]);
      return {
        id: existingSlip.id,
        updated: true,
        file_url: fileUrl,
        file_format: fileFormat,
        month_tag: monthTag || 'unspecified',
      };
    }

    const result = await db.insert('tbl_salary_slips', {
      user_id: userId,
      loan_application_id: applicationId,
      file_url: fileUrl,
      file_format: fileFormat,
      month_tag: monthTag || 'unspecified',
      verification_status: 'pending',
      uploaded_by: adminId || null,
      source: adminId ? 'admin' : 'user'
    });

    return {
      id: result.insertId,
      updated: false,
      file_url: fileUrl,
      file_format: fileFormat,
      month_tag: monthTag || 'unspecified',
    };
  }

  async deleteSalarySlip(applicationId, slipId, adminId, ipAddress = null) {
    const roleRow = await db.query(
      `SELECT r.role_code FROM ${TABLES.ADMINS} a
       JOIN ${TABLES.ROLES} r ON a.role_id = r.id
       WHERE a.id = ?`,
      [adminId]
    );
    const roleCode = String(roleRow?.role_code || '').toLowerCase();
    const allowedRoles = [
      'credit_manager',
      'underwriter',
      'approver',
      'underwriter_approver',
      'super_admin',
      'org_admin',
      'admin',
    ];
    if (!allowedRoles.includes(roleCode)) {
      const err = new Error('Permission denied: salary slip deletion is restricted');
      err.statusCode = 403;
      throw err;
    }

    const app = await db.select(
      TABLES.LOAN_APPLICATIONS,
      'id, user_id',
      'id = ?',
      [applicationId]
    );
    if (!app) {
      const err = new Error('Application not found');
      err.statusCode = 404;
      throw err;
    }

    const id = Number(slipId);
    if (!Number.isSafeInteger(id) || id <= 0) {
      const err = new Error('Invalid salary slip ID');
      err.statusCode = 400;
      throw err;
    }
    const slip = await db.select(
      'tbl_salary_slips',
      'id, user_id, loan_application_id, file_url, cloudinary_public_id, month_tag, verification_status',
      'id = ? AND loan_application_id = ?',
      [id, app.id]
    );
    if (!slip) {
      const err = new Error('Employment proof not found');
      err.statusCode = 404;
      throw err;
    }

    await db.delete('tbl_salary_slips', 'id = ? AND loan_application_id = ?', [id, app.id]);

    const fileRef = slip.file_url || slip.cloudinary_public_id;
    if (fileRef) {
      const shared = await isStorageObjectShared(fileRef, {
        table: TABLES.SALARY_SLIPS,
        excludeId: id,
      });
      if (!shared) {
        await s3Service.deleteObject(fileRef).catch((err) => {
          console.warn('[deleteSalarySlip] S3 delete warning:', err.message);
        });
      }
    }

    await logAdminActivity(
      adminId,
      'DELETE_EMPLOYMENT_PROOF',
      'tbl_salary_slips',
      id,
      slip.user_id || app.user_id,
      { month_tag: slip.month_tag, verification_status: slip.verification_status },
      { deleted: true },
      ipAddress
    );
    return { deleted: true, id };
  }

  async uploadEsignDocument(applicationId, docType, fileUrl, fileFormat = 'application/pdf', adminId = null, ipAddress = null) {
    console.log(`[AdminService] Uploading E-Sign Doc: AppId=${applicationId}, Type=${docType}, URL=${fileUrl}`);

    const application = await db.select(
      TABLES.LOAN_APPLICATIONS,
      'id, user_id, application_status, esign_status',
      'id = ?',
      [applicationId]
    );
    if (!application) throw new Error('Application not found');

    if ([APPLICATION_STATUS.REJECTED, APPLICATION_STATUS.OFFER_REJECTED, APPLICATION_STATUS.CLOSED].includes(application.application_status)) {
      throw new Error(`This application is in a terminal state (${application.application_status.replace(/_/g, ' ')}) and cannot be modified.`);
    }

    const isLoanAgreement = docType === 'loan_agreement';
    const appEsignStatus = String(application.esign_status || '').toLowerCase();
    const alreadyComplete =
      application.application_status === APPLICATION_STATUS.ESIGN_COMPLETED ||
      ['signed', 'completed'].includes(appEsignStatus);

    if (isLoanAgreement && !alreadyComplete && application.application_status !== APPLICATION_STATUS.ESIGN_PENDING) {
      throw new Error(
        `E-Sign cannot be completed from '${application.application_status}'. Video must be verified first.`
      );
    }

    const existingDoc = await db.select(
      TABLES.ESIGN_DOCUMENTS,
      'id, esign_status',
      'loan_application_id = ? AND document_type = ?',
      [applicationId, docType]
    );

    const signedAt = moment().format('YYYY-MM-DD HH:mm:ss');
    const agreementPatch = isLoanAgreement
      ? { esign_provider: 'esign_direct' }
      : {};

    let docId;
    if (existingDoc) {
      console.log(`[AdminService] Updating existing doc (Composite Key)`);
      await db.update(TABLES.ESIGN_DOCUMENTS, {
        document_url: fileUrl,
        signed_document_url: fileUrl,
        esign_status: 'signed',
        file_format: fileFormat,
        signed_at: signedAt,
        ...agreementPatch,
      }, 'loan_application_id = ? AND document_type = ?', [applicationId, docType]);
      docId = existingDoc.id;
    } else {
      const insertPayload = {
        loan_application_id: applicationId,
        user_id: application.user_id,
        document_type: docType,
        document_url: fileUrl,
        signed_document_url: fileUrl,
        esign_status: 'signed',
        file_format: fileFormat,
        signed_at: signedAt,
        ...agreementPatch,
      };
      console.log('[AdminService] Final Insert Payload:', JSON.stringify(insertPayload, null, 2));
      const result = await db.insert(TABLES.ESIGN_DOCUMENTS, insertPayload);
      docId = result.insertId;
    }

    if (isLoanAgreement) {
      const esignService = require('../../../kyc/services/esignService');
      await esignService.finalizeEsignCompleted({
        applicationId,
        userId: application.user_id,
        signedUrl: fileUrl,
        provider: 'esign_direct',
        adminId,
        reason: 'Staff uploaded signed agreement (external e-sign vendor)',
      });

      if (adminId) {
        await logAdminActivity(
          adminId,
          'UPLOAD_SIGNED_AGREEMENT',
          'tbl_loan_applications',
          applicationId,
          application.user_id,
          { status: application.application_status },
          { status: APPLICATION_STATUS.ESIGN_COMPLETED, signed_document_url: fileUrl },
          ipAddress
        );
      }
    }

    return {
      id: docId,
      updated: Boolean(existingDoc),
      completed: isLoanAgreement,
      document_type: docType,
      signed_document_url: fileUrl,
      esign_status: 'signed',
      esign_provider: isLoanAgreement ? 'esign_direct' : undefined,
    };
  }

  async uploadBankStatement(userId, applicationId, fileUrl, fileFormat = 'application/pdf', statementPassword = null) {
    // 🛡️ READ-ONLY WORKFLOW GUARD
    const app = await db.select(TABLES.LOAN_APPLICATIONS, 'application_status', 'id = ?', [applicationId]);
    if (app && [APPLICATION_STATUS.REJECTED, APPLICATION_STATUS.OFFER_REJECTED, APPLICATION_STATUS.CLOSED].includes(app.application_status)) {
      throw new Error(`This application is in a terminal state (${app.application_status.replace(/_/g, ' ')}) and cannot be modified.`);
    }

    const result = await db.insert(TABLES.BANK_STATEMENTS, {
      user_id: userId,
      loan_application_id: applicationId,
      statement_url: fileUrl,
      file_format: fileFormat,
      fetch_type: 'upload',
      analysis_status: 'completed',
      bank_name: 'Admin Uploaded',
      account_number_masked: 'XXXX-XXXX-XXXX',
      statement_password: statementPassword || null,
      uploaded_at: moment().format('YYYY-MM-DD HH:mm:ss'),
      created_at: moment().format('YYYY-MM-DD HH:mm:ss')
    });

    return {
      id: result.insertId,
      statement_url: fileUrl,
      file_format: fileFormat,
      bank_name: 'Admin Uploaded',
      analysis_status: 'completed',
      has_password: Boolean(statementPassword),
      statement_password: statementPassword || null,
      created_at: moment().format('YYYY-MM-DD HH:mm:ss'),
    };
  }

  async updateBankStatementPassword(applicationId, statementId, statementPassword) {
    const row = await db.select(
      TABLES.BANK_STATEMENTS,
      'id, loan_application_id',
      'id = ? AND loan_application_id = ?',
      [statementId, applicationId]
    );
    if (!row) throw new Error('Bank statement not found');
    const password = statementPassword != null ? String(statementPassword) : '';
    await db.update(
      TABLES.BANK_STATEMENTS,
      { statement_password: password || null },
      'id = ?',
      [statementId]
    );
    return {
      id: statementId,
      has_password: Boolean(password),
      statement_password: password || null,
    };
  }

  // ==========================================
  // FINALIZED DISBURSEMENT (Internal)
  // ==========================================
  async finalizeDisbursement(applicationId, adminId, ipAddress) {
    return await require('../disbursement/disbursementService').initiateDisbursement(applicationId, adminId, ipAddress);
  }
}

const _instance = new ExporterClass();
module.exports = {};
for (const method of Object.getOwnPropertyNames(ExporterClass.prototype)) {
  if (method !== 'constructor') {
    module.exports[method] = _instance[method].bind(_instance);
  }
}
