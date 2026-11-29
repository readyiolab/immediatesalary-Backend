const db = require('../../../config/database');
const TABLES = require('../../../config/tables');
const kycService = require('../services/kycService');
const esignService = require('../services/esignService');
const { successResponse, errorResponse, serverError } = require('../../../utils/common/helpers');
const { logAdminActivity } = require('../../admin/services/shared/shared');
const cache = require('../../../services/infra/cacheService');
const { clearCache } = require('../../../middleware/cacheMiddleware');
const { clearApplicationDetailCache } = require('../../admin/services/applications/applicationCache');
const { staffRoleAllowed, assertDigioStaffAction, SELFIE_STAFF_ROLES } = require('../utils/staffAccess');
const { tryAutoEvaluateAfterStaffVerifications } = require('../../bre/service/breStaffTrigger');
const { resolveActiveApplicationIdForUser } = require('../../../utils/loan/loanQueryHelpers');

async function attachBreAfterStaffVerification(applicationId, userId, payload = {}) {
  if (!applicationId || !userId) {
    return payload;
  }
  try {
    const breOutcome = await tryAutoEvaluateAfterStaffVerifications(userId, applicationId, {
      skipIfExists: true,
      ruleType: 'approval'
    });
    if (!breOutcome) {
      return payload;
    }
    return { ...payload, breAutoEvaluation: breOutcome };
  } catch (err) {
    console.error('[BRE] Auto-eval after staff verification:', err.message);
    return payload;
  }
}

/** Fire-and-forget BRE so staff verify HTTP responses are not blocked. */
function scheduleBreAfterStaffVerification(applicationId, userId) {
  if (!applicationId || !userId) return;
  setImmediate(() => {
    tryAutoEvaluateAfterStaffVerifications(userId, applicationId, {
      skipIfExists: true,
      ruleType: 'approval',
    }).catch((err) => {
      console.error('[BRE] Auto-eval after staff verification (deferred):', err.message);
    });
  });
}

async function clearCachesAfterBankVerify(adminId, userId, applicationId) {
  clearApplicationDetailCache(applicationId);
  const tasks = [cache.clearPattern('admin:applications:*')];
  if (adminId) tasks.push(clearCache(adminId));
  if (userId) tasks.push(clearCache(userId));
  await Promise.all(tasks.map((p) => Promise.resolve(p).catch((err) => {
    console.warn('[KYC] cache clear skipped:', err.message);
  })));
}

exports.initiateDigiLockerKYC = async (req, res) => {
  try {
    const userId = req.user.userId;
    const result = await kycService.initiateDigiLockerKYC(userId);
    await clearCache(userId);
    return successResponse(res, 'DigiLocker Identity Verification Started', result);
  } catch (error) {
    if (error.message.includes('Please complete') || error.message.includes('already verified')) {
      return errorResponse(res, error.message, 400);
    }
    return serverError(res, error);
  }
};

exports.digiLockerCallback = async (req, res) => {
  try {
    const { code, state } = req.query;
    await kycService.digiLockerCallback(code, state);

    const frontendUrl = process.env.FRONTEND_URL || 'https://loan.lendigomicrocare.com';
    return res.redirect(`${frontendUrl}/kyc/callback?status=success`);
  } catch (error) {
    console.error('DigiLocker callback error:', error);
    const frontendUrl = process.env.FRONTEND_URL || 'https://loan.lendigomicrocare.com';
    return res.redirect(`${frontendUrl}/kyc/callback?status=error`);
  }
};

exports.getKYCStatus = async (req, res) => {
  try {
    const userId = req.user.userId;
    const result = await kycService.getKYCStatus(userId);
    return successResponse(res, result.status === 'not_started' ? 'Identity verification not started' : 'Identity verification status fetched', result);
  } catch (error) {
    return serverError(res, error);
  }
};

exports.uploadSelfie = async (req, res) => {
  try {
    const userId = req.uploadUserId || req.user?.userId || req.user?.id;
    const { latitude, longitude, applicationId } = req.body;

    if (!req.file) {
      return errorResponse(res, 'Selfie image is required', 400);
    }

    const result = await kycService.uploadSelfie(userId, req.file, {
      latitude,
      longitude,
      applicationId: applicationId || req.query?.applicationId || null,
    });
    await clearCache(userId);
    return successResponse(res, 'Selfie Photo Uploaded Successfully', result);
  } catch (error) {
    return errorResponse(res, error.message || 'Failed to upload selfie', 400);
  }
};

/**
 * Save selfie after direct S3 upload
 * Body: { url, publicId, latitude, longitude }
 */
exports.saveSelfie = async (req, res) => {
  try {
    const userId = req.uploadUserId || req.user?.userId || req.user?.id;
    const { url, publicId, latitude, longitude, applicationId } = req.body;

    if (!url || !publicId) {
      return errorResponse(res, 'url and publicId are required', 400);
    }

    const s3Service = require('../../../services/infra/s3Service');
    try {
      s3Service.validateOwnedStorageUrl(url);
    } catch (validationError) {
      return errorResponse(res, validationError.message, 400);
    }

    const file = {
      path: url,
      filename: publicId,
      mimetype: 'image/jpeg',
    };

    const result = await kycService.uploadSelfie(userId, file, {
      latitude,
      longitude,
      applicationId: applicationId || req.query?.applicationId || null,
    });
    clearCache(userId).catch((err) =>
      console.error('[KYC] Selfie cache clear failed:', err.message)
    );
    return successResponse(res, 'Selfie Photo Saved Successfully', result);
  } catch (error) {
    return errorResponse(res, error.message || 'Failed to save selfie', 400);
  }
};

exports.getSelfieStatus = async (req, res) => {
  try {
    const userId = req.user.userId;
    const result = await kycService.getSelfieStatus(userId);
    return successResponse(res, result.status === 'not_uploaded' ? 'Selfie photo not found' : 'Selfie verification status fetched', result);
  } catch (error) {
    return serverError(res, error);
  }
};

/**
 * Admin/Ops: Reject an uploaded selfie and request re-upload
 */
exports.rejectSelfie = async (req, res) => {
  try {
    const { applicationId } = req.params;

    if (!staffRoleAllowed(req, SELFIE_STAFF_ROLES)) {
      return errorResponse(res, 'Unauthorized action.', 403);
    }

    const { reason } = req.body;
    const result = await kycService.rejectSelfie(applicationId, reason || 'Image is blurry or unclear.');
    await clearCache(req.user.id);
    await cache.clearPattern('admin:applications:*');
    clearApplicationDetailCache(applicationId);
    return successResponse(res, result.message || 'Selfie retake link sent.', result);
  } catch (error) {
    return errorResponse(res, error.message || 'Failed to reject selfie', 400);
  }
};

/**
 * Admin: Initiate DigiO KYC for an application
 */
exports.initiateDigioKYC = async (req, res) => {
  try {
    const { applicationId } = req.params;

    const allowedRoles = ['admin', 'super_admin', 'telecaller', 'operations', 'credit_manager', 'operations_manager', 'underwriter'];
    if (!staffRoleAllowed(req, allowedRoles)) {
      return errorResponse(res, 'Unauthorized action', 403);
    }
    try {
      await assertDigioStaffAction(req, { applicationId });
    } catch (gateErr) {
      return errorResponse(res, gateErr.message || 'Unauthorized action', gateErr.statusCode || 403);
    }

    const force = Boolean(req.body?.force === true || req.body?.force === 'true' || req.query?.force === 'true' || req.query?.force === true);

    const result = await kycService.initiateDigioKYC(applicationId, {
      initiatedBy: 'admin',
      actorId: req.user.userId,
      force,
    });
    // Clear cache for the user associated with this application
    const db = require('../../../config/database');
    const loanApp = await db.select('tbl_loan_applications', 'user_id', 'id = ?', [applicationId]);
    if (loanApp) await clearCache(loanApp.user_id);

    return successResponse(res, result.alreadyVerified ? result.message : 'Digitap DigiLocker KYC started', result);
  } catch (error) {
    const { DIGILOCKER_BUSY_MESSAGE } = require('../../../services/kyc/digitapDigilockerService');
    const isCircuitOpen =
      error.code === 'DIGITAP_DIGILOCKER_CIRCUIT_OPEN' ||
      /circuit breaker is open/i.test(String(error.message || '')) ||
      /DigitapDigilocker/i.test(String(error.message || ''));
    if (isCircuitOpen) {
      return errorResponse(res, DIGILOCKER_BUSY_MESSAGE, 503);
    }
    return errorResponse(res, error.message || 'Failed to initiate Digitap KYC', 400);
  }
};

/**
 * Customer: Start DigiLocker eKYC for own application (reuses admin DigiLocker path).
 */
exports.customerInitiateDigilockerKYC = async (req, res) => {
  try {
    const userId = req.user.userId;
    const bodyAppId = req.body?.applicationId || req.body?.application_id || null;
    const queryAppId = req.query?.applicationId || null;
    let applicationId = bodyAppId || queryAppId || null;

    if (applicationId) {
      const { resolveApplicationRef } = require('../../../utils/loan/resolveApplicationRef');
      try {
        applicationId = await resolveApplicationRef(applicationId);
      } catch {
        return errorResponse(res, 'Application not found', 404);
      }
      const loanApp = await require('../../../config/database').select(
        'tbl_loan_applications',
        'id, user_id',
        'id = ?',
        [applicationId]
      );
      if (!loanApp) {
        return errorResponse(res, 'Application not found', 404);
      }
      if (Number(loanApp.user_id) !== Number(userId)) {
        return errorResponse(res, 'Unauthorized action', 403);
      }
    } else {
      applicationId = await resolveActiveApplicationIdForUser(userId);
      if (!applicationId) {
        return errorResponse(res, 'No active application found to start eKYC', 400);
      }
    }

    const frontendBase = String(
      process.env.FRONTEND_URL || 'https://loan.lendigomicrocare.com'
    )
      .split(',')[0]
      .trim()
      .replace(/\/$/, '');
    const redirectionUrl = `${frontendBase}/dashboard?kyc=complete`;

    // F10: customers cannot force-restart DigiLocker after a verified KYC (identity overwrite).
    const forceRequested = Boolean(
      req.body?.force === true ||
        req.body?.force === 'true' ||
        req.query?.force === 'true' ||
        req.query?.force === true
    );
    if (forceRequested) {
      return errorResponse(
        res,
        'Cannot force re-run DigiLocker after verification. Contact support if identity correction is required.',
        403
      );
    }

    const result = await kycService.initiateDigioKYC(applicationId, {
      initiatedBy: 'customer',
      actorId: userId,
      skipEmail: true,
      redirectionUrl,
      force: false,
    });

    await clearCache(userId);

    return successResponse(
      res,
      result.alreadyVerified ? result.message : 'Digitap DigiLocker eKYC started',
      result
    );
  } catch (error) {
    const { DIGILOCKER_BUSY_MESSAGE } = require('../../../services/kyc/digitapDigilockerService');
    const isCircuitOpen =
      error.code === 'DIGITAP_DIGILOCKER_CIRCUIT_OPEN' ||
      /circuit breaker is open/i.test(String(error.message || '')) ||
      /DigitapDigilocker/i.test(String(error.message || ''));
    if (isCircuitOpen) {
      return errorResponse(res, DIGILOCKER_BUSY_MESSAGE, 503);
    }
    return errorResponse(res, error.message || 'Failed to start eKYC', 400);
  }
};

/**
 * Public: Digitap DigiLocker webhook (Success / failure)
 */
exports.digitapDigilockerWebhook = async (req, res) => {
  try {
    const payload = req.body || {};
    console.log(
      `[Digitap DigiLocker Webhook] Received status=${payload.status || 'n/a'} txn=${payload.transactionId || payload.txnId || 'n/a'}`
    );

    const hookResult = await kycService.handleDigitapDigilockerWebhook(payload);

    await cache.clearPattern('admin:applications:*');
    try {
      const { clearCache } = require('../../../middleware/cacheMiddleware');
      await clearCache('WEBHOOK_TRIGGER');
    } catch (e) {}

    try {
      const socketService = require('../../../utils/infra/socket');
      const sockPayload = {
        time: Date.now(),
        source: 'digitap_digilocker',
        userId: hookResult?.userId || null,
        applicationId: hookResult?.applicationId || null,
      };
      socketService.broadcast('KYC_WEBHOOK_RECEIVED', sockPayload);
      socketService.broadcast('DIGIO_WEBHOOK_RECEIVED', sockPayload);
    } catch (e) {
      console.error('Socket emit failed for DigiLocker webhook', e);
    }

    return res.status(200).send('OK');
  } catch (error) {
    console.error('Digitap DigiLocker Webhook Error:', error.message);
    return res.status(200).send('OK');
  }
};

/**
 * Public: Digitap Digi-Sign webhook (signed document + meta)
 * Body: { code, model: { docId, url, signers[] } }
 */
exports.digitapEsignWebhook = async (req, res) => {
  try {
    const digitapEsignService = require('../../../services/kyc/digitapEsignService');
    const payload = req.body || {};
    const model = payload.model || payload.data || payload;
    const docId = model.docId || model.doc_id || payload.docId || null;
    const downloadUrl = digitapEsignService.esignDownloadUrlFromModel(model);
    const signers = Array.isArray(model.signers) ? model.signers : [];

    console.log(
      `[Digitap Digi-Sign Webhook] code=${payload.code || 'n/a'} docId=${docId || 'n/a'} signers=${signers.length}`
    );

    if (!docId) {
      console.warn('[Digitap Digi-Sign Webhook] Missing docId — ack only');
      return res.status(200).send('OK');
    }

    const anySigned = digitapEsignService.webhookHasSignedSigner(signers);

    if (!anySigned) {
      console.log(`[Digitap Digi-Sign Webhook] doc ${docId} not fully signed yet — ack`);
      return res.status(200).send('OK');
    }

    await esignService.handleEsignCompletion(docId, { downloadUrl, signers });

    await cache.clearPattern('admin:applications:*');
    try {
      await clearCache('WEBHOOK_TRIGGER');
    } catch (e) {}

    return res.status(200).send('OK');
  } catch (error) {
    console.error('Digitap Digi-Sign Webhook Error:', error.message);
    return res.status(200).send('OK');
  }
};

exports.initiateEsign = async (req, res) => {
  try {
    // Check if requester is authorized
    const allowedRoles = [
      'admin',
      'super_admin',
      'operations',
      'operations_manager',
      'credit_manager',
      'underwriter',
    ];
    if (!staffRoleAllowed(req, allowedRoles)) {
      return errorResponse(res, 'Unauthorized action', 403);
    }

    const { applicationId } = req.params;
    const adminId = req.user.id;
    const appIdNum = Number(applicationId);

    const esignOptions = {
      adminId,
      role: req.user?.role_code || req.user?.role,
      overrideRemark: req.body?.override_remark || req.body?.overrideRemark,
      regenerate: req.body?.regenerate === true,
    };

    // Validate before queuing so the caller gets a clear reason on this request
    // instead of waiting on a background socket event that may never arrive.
    const precheck = await esignService.assertEsignPreconditions(applicationId, esignOptions);
    if (!precheck.ok) {
      console.warn(
        `[KycController] E-Sign blocked for App: ${applicationId} (${precheck.code}): ${precheck.message}`
      );
      return errorResponse(res, precheck.message, 409, { code: precheck.code });
    }

    console.log(`[KycController] Starting in-process E-Sign for Application: ${applicationId} by Admin: ${adminId}`);

    // Process in this API process (has Socket.io). Do NOT rely on RabbitMQ consumers —
    // after broker reconnect, publish can succeed while consumers are gone, so e-sign
    // stays "queued" forever and Digio/sanction emails never fire.
    setImmediate(async () => {
      const socketService = require('../../../utils/infra/socket');
      try {
        const result = await esignService.initiateEsign(applicationId, esignOptions);
        console.log(`[KycController] E-Sign completed for App: ${applicationId}`);
        if (esignOptions.regenerate) {
          try {
            await cache.clearPattern('admin:applications:*');
            await clearApplicationDetailCache(applicationId);
          } catch (e) {}
        }
        let message = 'E-Sign request initiated successfully';
        if (result.alreadySigned) {
          message = 'Customer had already signed — signed agreement saved.';
        } else if (result.regenerated) {
          message = 'New e-sign link generated and sent to customer';
        } else if (result.alreadySent) {
          message = 'E-sign already sent — waiting for customer';
        }
        const payload = {
          applicationId: result.applicationId || appIdNum,
          application_number: result.applicationNumber || null,
          message,
          signingUrl: result.signing_url || result.signingLink,
          alreadySent: Boolean(result.alreadySent),
          alreadySigned: Boolean(result.alreadySigned),
          regenerated: Boolean(result.regenerated),
          requestId: result.requestId || null,
          tokenId: result.tokenId || null,
          identifier: result.identifier || null,
          provider: result.provider || null,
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
        console.error(`[KycController] E-Sign failed for App: ${applicationId}:`, error.message);
        const errPayload = {
          applicationId: precheck.applicationId || appIdNum,
          application_number: precheck.applicationNumber || null,
          error: error.message || 'Failed to initiate E-Sign',
          code: error.code || null,
        };
        if (adminId) {
          socketService.sendToAdmin(adminId, 'ESIGN_INITIATED_ERROR', errPayload);
        }
        socketService.broadcast('APPLICATION_UPDATED', {
          applicationId: errPayload.applicationId,
          application_number: errPayload.application_number,
          type: 'ESIGN_ERROR',
          error: errPayload.error,
        });
      }
    });

    return successResponse(res, 'E-Sign request has been queued for processing. You will be notified shortly.', {
      applicationId,
      status: 'queued',
    });
  } catch (error) {
    console.error('Initiate E-Sign error:', error);
    return serverError(res, error);
  }
};

/**
 * Staff: pull e-sign status from Digio or Digitap (provider-aware).
 * Fallback for when the webhook has not been registered/delivered.
 */
exports.checkEsignStatus = async (req, res) => {
  try {
    const allowedRoles = [
      'admin',
      'super_admin',
      'operations',
      'operations_manager',
      'credit_manager',
      'underwriter',
    ];
    const isStaff = staffRoleAllowed(req, allowedRoles);
    const userId = req.user?.userId || req.user?.id;

    const { applicationId } = req.params;
    const db = require('../../../config/database');
    const TABLES = require('../../../config/tables');
    const digitapEsignService = require('../../../services/kyc/digitapEsignService');
    const digioService = require('../../../services/kyc/digioService');
    const { isDigioDocumentSigned } = require('../../../services/kyc/digioService');

    const application = await db.select(
      TABLES.LOAN_APPLICATIONS,
      'id, user_id, esign_status, esign_request_id, application_status',
      'id = ?',
      [applicationId]
    );
    if (!application) {
      return errorResponse(res, 'Application not found', 404);
    }

    if (!isStaff) {
      if (!userId || String(application.user_id) !== String(userId)) {
        return errorResponse(res, 'Unauthorized action', 403);
      }
    }

    const esignRows = await db.queryAll(
      `SELECT id, esign_request_id, esign_status, esign_response, esign_provider
       FROM ${TABLES.ESIGN_DOCUMENTS}
       WHERE loan_application_id = ? AND document_type = ?
       ORDER BY id DESC
       LIMIT 1`,
      [applicationId, 'loan_agreement']
    );
    const esignDoc = Array.isArray(esignRows) ? esignRows[0] : null;
    const provider = String(esignDoc?.esign_provider || '').toLowerCase() || 'digitap';

    const docIds = [];
    const currentDocId = esignDoc?.esign_request_id || application.esign_request_id || null;
    if (currentDocId) docIds.push(String(currentDocId));
    const previousDocId = digitapEsignService.readPreviousEsignDocId(esignDoc?.esign_response);
    if (previousDocId && !docIds.includes(previousDocId)) docIds.push(previousDocId);

    if (!docIds.length) {
      return errorResponse(res, 'No e-sign request found. Send to sign first.', 400);
    }

    const alreadySigned = ['signed', 'completed', 'success'].includes(
      String(esignDoc?.esign_status || application.esign_status || '').toLowerCase()
    );
    if (alreadySigned) {
      try {
        const socketService = require('../../../utils/infra/socket');
        socketService.broadcast('APPLICATION_UPDATED', {
          applicationId: application.id,
          type: 'esign_completed',
          status: 'esign_completed',
          message: 'E-Sign completed',
        });
        socketService.broadcast('KYC_WEBHOOK_RECEIVED', {
          time: Date.now(),
          source: provider === 'digio' ? 'digio_esign' : 'digitap_esign',
          applicationId: application.id,
        });
      } catch (e) {}
      return successResponse(res, 'E-sign already completed', { docId: docIds[0], status: 'signed' });
    }

    console.log(
      `[KycController] Checking ${provider} e-sign status for App: ${applicationId} docs=${docIds.join(',')}`
    );

    let pendingMeta = null;
    let signedMeta = null;
    let lastError = null;

    if (provider === 'digio') {
      for (const docId of docIds) {
        try {
          const meta = await digioService.getDocumentDetails(docId);
          if (isDigioDocumentSigned(meta)) {
            signedMeta = { docId, meta, provider: 'digio' };
            break;
          }
          if (!pendingMeta) pendingMeta = { docId, meta, provider: 'digio' };
        } catch (lookupErr) {
          lastError = lookupErr;
          console.warn(
            `[KycController] Digio getDocumentDetails failed for ${docId}: ${lookupErr.message}`
          );
        }
      }
    } else {
      for (const docId of docIds) {
        try {
          const meta = await digitapEsignService.getEsignDoc(docId);
          if (digitapEsignService.isDigitapEsignComplete(meta)) {
            signedMeta = { docId, meta, provider: 'digitap' };
            break;
          }
          if (!pendingMeta) pendingMeta = { docId, meta, provider: 'digitap' };
        } catch (lookupErr) {
          lastError = lookupErr;
          console.warn(
            `[KycController] get-esign-doc failed for ${docId} (${lookupErr.code || 'n/a'}): ${lookupErr.message}`
          );
        }
      }
    }

    if (signedMeta) {
      if (signedMeta.provider === 'digio') {
        await esignService.handleEsignCompletion(signedMeta.docId);
      } else {
        await esignService.handleEsignCompletion(signedMeta.docId, {
          downloadUrl: signedMeta.meta.downloadUrl,
          signers: signedMeta.meta.signers,
        });
      }

      await cache.clearPattern('admin:applications:*');
      try {
        await clearApplicationDetailCache(applicationId);
      } catch (e) {}
      try {
        const { clearApplicationStakeholderCaches } = require('../../../middleware/cacheMiddleware');
        await clearApplicationStakeholderCaches(applicationId);
      } catch (e) {}

      return successResponse(res, 'E-sign is complete. Signed document saved.', {
        docId: signedMeta.docId,
        status: 'signed',
      });
    }

    if (pendingMeta) {
      const parties =
        Array.isArray(pendingMeta.meta.signing_parties)
          ? pendingMeta.meta.signing_parties
          : Array.isArray(pendingMeta.meta.signers)
            ? pendingMeta.meta.signers
            : [];
      return successResponse(res, 'Customer has not signed yet. Ask them to open the signing link.', {
        docId: pendingMeta.docId,
        status: 'pending',
        signers: parties.map((s) => ({
          signerType: s.signerType || s.type || null,
          state: s.state || s.status || null,
        })),
      });
    }

    throw lastError || new Error('Failed to check e-sign status');
  } catch (error) {
    console.error('Check E-Sign status error:', error.message);
    return errorResponse(res, error.message || 'Failed to check e-sign status', 400);
  }
};

/**
 * Public: DigiO Webhook
 */
exports.digioWebhook = async (req, res) => {
  try {
    const payload = req.body;
    const eventName = payload?.event?.toLowerCase() || '';

    console.log(`[DigioWebhook] Received ${eventName} | ID: ${payload.id || 'N/A'}`);
    console.log(`[DigioWebhook] RAW Headers:`, JSON.stringify(req.headers));
    console.log(`[DigioWebhook] RAW Body:`, JSON.stringify(payload));

    // Helper to extract ID from nested Digio payload
    const extractId = (p) => {
      const docId = p.payload?.document?.id || p.id;
      const kycId = p.payload?.kyc_request?.id;
      const digilockerKycId = p.payload?.digilocker_request?.kyc_request_id;
      const mandateId = p.payload?.mandate?.id;
      const ev = String(p.event || '').toLowerCase();

      if (ev.includes('digilocker') || ev.includes('documents.pulled')) {
        return digilockerKycId || kycId || p.id;
      }
      if (ev.includes('doc') || ev.includes('esign')) return p.payload?.document?.id || p.id;
      if (ev.includes('kyc')) return kycId || digilockerKycId || p.id;
      if (ev.includes('mandate')) return mandateId || p.id;

      return docId || kycId || digilockerKycId || mandateId;
    };

    const requestId = extractId(payload);
    const signature = req.headers['x-digio-signature'] || req.headers['x-digio-checksum'];

    await kycService.handleDigioWebhook(payload, signature, req.rawBody, requestId);

    if (eventName === 'doc.signed' || eventName === 'document_signed') {
      if (requestId) {
        console.log(`[DigioWebhook] Processing e-sign completion for: ${requestId}`);
        await esignService.handleEsignCompletion(requestId);
      }
    }

    if (['kyc.completed', 'kyc.request.completed', 'kyc_request_completed', 'kyc_completed'].includes(eventName)) {
        console.log(`[DigioWebhook] Processing KYC logic for: ${requestId}`);
    }

    if (['mandate.completed', 'mandate.success', 'mandate_completed', 'mandate_success', 'mandate.registered'].includes(eventName)) {
      if (requestId) {
        const mandateService = require('../services/mandateService');
        await mandateService.handleMandateCompletion(requestId, payload);
      }
    }

    if (['mandate.failed', 'mandate.rejected', 'mandate_failed', 'mandate_rejected'].includes(eventName)) {
      if (requestId) {
        const mandateService = require('../services/mandateService');
        await mandateService.handleMandateFailure(requestId, payload);
      }
    }

    await cache.clearPattern('admin:applications:*');
    try {
        const { clearCache } = require('../../../middleware/cacheMiddleware');
        await clearCache('WEBHOOK_TRIGGER');
    } catch (e) {}

    try {
        const socketService = require('../../../utils/infra/socket');
        const payload = { time: Date.now() };
        socketService.broadcast('KYC_WEBHOOK_RECEIVED', payload);
        socketService.broadcast('DIGIO_WEBHOOK_RECEIVED', payload); // legacy alias
    } catch (e) {
        console.error('Socket emit failed for webhook', e);
    }

    return res.status(200).send('OK');
  } catch (error) {
    console.error('Digio Webhook Error:', error);
    return res.status(200).send('OK');
  }
};

/**
 * Admin: Verify PAN-Aadhaar linkage
 */
exports.verifyPan = async (req, res) => {
  try {
    const { userId } = req.params;
    const { id_no, aadhaar, name, dob } = req.body || {};

    const allowedRoles = ['admin', 'super_admin', 'telecaller', 'operations', 'credit_manager', 'underwriter'];
    if (!staffRoleAllowed(req, allowedRoles)) {
      return errorResponse(res, 'Unauthorized action', 403);
    }
    try {
      await assertDigioStaffAction(req, { userId });
    } catch (gateErr) {
      return errorResponse(res, gateErr.message || 'Unauthorized action', gateErr.statusCode || 403);
    }

    if (!id_no || !aadhaar) {
      return errorResponse(res, 'id_no and aadhaar are required', 400);
    }

    const result = await kycService.verifyPan(userId, { id_no, aadhaar, name, dob });
    if (!result.success) {
      return errorResponse(res, result.message || 'PAN-Aadhaar link verification failed', result.inProgress ? 409 : 422);
    }

    await logAdminActivity(
      req.user.id,
      'PAN_VERIFICATION',
      'tbl_user_profiles',
      userId,
      userId,
      { pan_verified: 0 },
      { pan_verified: 1, panNumber: id_no }
    ).catch(err => console.error('[Audit] Failed to log PAN verification:', err));
    
    await clearCache(req.user.id);
    if (userId) await clearCache(userId);
    await cache.clearPattern('admin:applications:*');

    const applicationId = await resolveActiveApplicationIdForUser(userId);
    const responsePayload = await attachBreAfterStaffVerification(applicationId, userId, {
      ...result,
      data: result.data
    });
    const breMsg = responsePayload.breAutoEvaluation?.ran
      ? ' BRE credit decision completed automatically.'
      : '';

    return successResponse(res, `${result.message}${breMsg}`, responsePayload);
  } catch (error) {
    return errorResponse(res, error.message || 'PAN Verification Failed', error.statusCode || 400);
  }
};

/**
 * Admin: Verify the PAN-Aadhaar link after DigiLocker Aadhaar
 */
exports.manualVerifyPan = async (req, res) => {
  try {
    const { userId } = req.params;
    const { pan, id_no, aadhaar, name, remark } = req.body || {};

    const allowedRoles = ['admin', 'super_admin', 'telecaller', 'operations', 'credit_manager', 'underwriter'];
    if (!staffRoleAllowed(req, allowedRoles)) {
      return errorResponse(res, 'Unauthorized action', 403);
    }
    try {
      await assertDigioStaffAction(req, { userId });
    } catch (gateErr) {
      return errorResponse(res, gateErr.message || 'Unauthorized action', gateErr.statusCode || 403);
    }

    const panNumber = pan || id_no;
    if (!panNumber) {
      return errorResponse(res, 'pan (or id_no) is required', 400);
    }
    if (!aadhaar) {
      return errorResponse(res, 'aadhaar is required for PAN-Aadhaar link verification', 400);
    }
    if (!remark || String(remark).trim().length < 10) {
      return errorResponse(res, 'A remark of at least 10 characters is required', 400);
    }

    const result = await kycService.markPanVerifiedManual(userId, {
      pan: panNumber,
      aadhaar,
      name,
      remark,
      adminId: req.user.id,
    });
    if (!result.success) {
      return errorResponse(
        res,
        result.message || 'PAN-Aadhaar link verification failed',
        result.inProgress ? 409 : 422
      );
    }

    await logAdminActivity(
      req.user.id,
      'PAN_AADHAAR_LINK_VERIFICATION',
      'tbl_user_profiles',
      userId,
      userId,
      { pan_verified: 0 },
      { pan_verified: 1, panNumber, remark }
    ).catch((err) => console.error('[Audit] Failed to log PAN-Aadhaar verification:', err));

    await clearCache(req.user.id);
    if (userId) await clearCache(userId);
    await cache.clearPattern('admin:applications:*');

    const applicationId = await resolveActiveApplicationIdForUser(userId);
    const responsePayload = await attachBreAfterStaffVerification(applicationId, userId, result);
    const breMsg = responsePayload.breAutoEvaluation?.ran
      ? ' BRE credit decision completed automatically.'
      : '';

    return successResponse(res, `${result.message}${breMsg}`, responsePayload);
  } catch (error) {
    return errorResponse(res, error.message || 'PAN-Aadhaar link verification failed', error.statusCode || 400);
  }
};

/**
 * Admin: Verify Bank Details Standalone (Penny Drop)
 */
exports.verifyBankDetails = async (req, res) => {
  try {
    const { applicationId } = req.params;

    const allowedRoles = ['admin', 'super_admin', 'telecaller', 'operations', 'credit_manager', 'underwriter'];
    if (!staffRoleAllowed(req, allowedRoles)) {
      return errorResponse(res, 'Unauthorized action', 403);
    }
    try {
      await assertDigioStaffAction(req, { applicationId, allowBankVerify: true });
    } catch (gateErr) {
      return errorResponse(res, gateErr.message || 'Unauthorized action', gateErr.statusCode || 403);
    }

    const result = await kycService.verifyPennyDrop(applicationId);
    const userId = result.user_id || result.userId || null;

    await logAdminActivity(
      req.user.id,
      'BANK_PENNY_DROP_VERIFICATION',
      'tbl_disbursal_bank_details',
      applicationId,
      null,
      { status: 'pending' },
      { status: result.status, matchScore: result.fuzzyMatchScore, requestId: result.requestId }
    ).catch(err => console.error('[Audit] Failed to log bank verification:', err));

    await clearCachesAfterBankVerify(req.user.id, userId, applicationId);
    scheduleBreAfterStaffVerification(applicationId, userId);

    return successResponse(res, result.message, result);
  } catch (error) {
    return errorResponse(res, error.message || 'Bank Verification Failed', 400);
  }
};

/**
 * Admin: Manual bank verification (staff remark-gated, no DigiO call)
 */
exports.manualVerifyBank = async (req, res) => {
  try {
    const { applicationId } = req.params;
    const { remark } = req.body;

    const allowedRoles = ['admin', 'super_admin', 'telecaller', 'operations', 'credit_manager', 'underwriter'];
    if (!staffRoleAllowed(req, allowedRoles)) {
      return errorResponse(res, 'Unauthorized action', 403);
    }

    if (!remark || String(remark).trim().length < 10) {
      return errorResponse(res, 'A remark of at least 10 characters is required', 400);
    }

    const result = await kycService.manualVerifyBank(applicationId, req.user.id, remark);
    const userId = result.user_id || result.userId || null;

    await logAdminActivity(
      req.user.id,
      'MANUAL_BANK_VERIFICATION',
      'tbl_disbursal_bank_details',
      applicationId,
      null,
      { status: 'pending' },
      { status: 'manually_verified', remark }
    ).catch(err => console.error('[Audit] Failed to log manual bank verification:', err));

    await clearCachesAfterBankVerify(req.user.id, userId, applicationId);
    scheduleBreAfterStaffVerification(applicationId, userId);

    return successResponse(res, result.message, result);
  } catch (error) {
    return errorResponse(res, error.message || 'Manual bank verification failed', 400);
  }
};

/**
 * Assert loan owner may change bank after e-Mandate failure (self-service retry).
 */
async function assertOwnerMandateFailedBankRetry(req, applicationId) {
  if (req.user?.isAdmin) {
    const err = new Error('Use the staff bank update endpoint');
    err.statusCode = 403;
    throw err;
  }
  const customerUserId = req.user?.userId || req.user?.id;
  const application = await db.select(
    TABLES.LOAN_APPLICATIONS,
    'id, user_id, application_status, mandate_status',
    'id = ?',
    [applicationId]
  );
  if (!application) {
    const err = new Error('Application not found');
    err.statusCode = 404;
    throw err;
  }
  if (Number(application.user_id) !== Number(customerUserId)) {
    const err = new Error('Unauthorized action');
    err.statusCode = 403;
    throw err;
  }
  const appStatus = String(application.application_status || '').toLowerCase();
  if (!['esign_completed', 'mandate_pending'].includes(appStatus)) {
    const err = new Error('Bank details can only be updated while e-Mandate is pending');
    err.statusCode = 400;
    throw err;
  }
  if (String(application.mandate_status || '').toLowerCase() !== 'failed') {
    const err = new Error('Bank details can only be updated after e-Mandate failure. Contact support if you need help.');
    err.statusCode = 400;
    throw err;
  }
  return application;
}

/**
 * Customer: update disbursal bank after e-Mandate failure (before Retry e-Mandate).
 */
exports.customerUpdateBankAfterMandateFailure = async (req, res) => {
  try {
    const { applicationId } = req.params;
    const { ifsc_code, ifscCode, account_number, accountNumber } = req.body || {};
    await assertOwnerMandateFailedBankRetry(req, applicationId);

    const result = await kycService.updateDisbursalBankDetails(applicationId, {
      ifscCode: ifsc_code || ifscCode,
      accountNumber: account_number || accountNumber,
    });

    const userId = req.user?.userId || req.user?.id;
    if (userId) await clearCache(userId);
    clearApplicationDetailCache(applicationId);
    await cache.clearPattern('admin:applications:*');

    return successResponse(res, result.message || 'Bank details updated', result);
  } catch (error) {
    return errorResponse(
      res,
      error.message || 'Failed to update bank details',
      error.statusCode || 400
    );
  }
};

/**
 * Customer: penny-drop verify bank after updating details for e-Mandate retry.
 */
exports.customerVerifyBankAfterMandateFailure = async (req, res) => {
  try {
    const { applicationId } = req.params;
    const application = await assertOwnerMandateFailedBankRetry(req, applicationId);

    const result = await kycService.verifyPennyDrop(applicationId);
    const userId = application.user_id || req.user?.userId || req.user?.id;
    if (userId) await clearCache(userId);
    clearApplicationDetailCache(applicationId);
    await cache.clearPattern('admin:applications:*');

    return successResponse(res, result.message || 'Bank verified', result);
  } catch (error) {
    return errorResponse(
      res,
      error.message || 'Bank verification failed',
      error.statusCode || 400
    );
  }
};

/**
 * Admin: Edit disbursal bank IFSC / account (resets penny verification)
 */
exports.updateDisbursalBankDetails = async (req, res) => {
  try {
    const { applicationId } = req.params;
    const { ifsc_code, ifscCode, account_number, accountNumber } = req.body || {};

    const allowedRoles = ['admin', 'super_admin', 'telecaller', 'operations', 'operations_manager', 'credit_manager', 'underwriter'];
    if (!staffRoleAllowed(req, allowedRoles)) {
      return errorResponse(res, 'Unauthorized action', 403);
    }
    try {
      await assertDigioStaffAction(req, { applicationId, allowBankVerify: true });
    } catch (gateErr) {
      return errorResponse(res, gateErr.message || 'Unauthorized action', gateErr.statusCode || 403);
    }

    const result = await kycService.updateDisbursalBankDetails(applicationId, {
      ifscCode: ifsc_code || ifscCode,
      accountNumber: account_number || accountNumber,
    });

    await logAdminActivity(
      req.user.id,
      'BANK_DETAILS_UPDATE',
      'tbl_disbursal_bank_details',
      applicationId,
      null,
      null,
      {
        ifsc_code: result.ifsc_code,
        account_number_masked: result.account_number_masked,
      }
    ).catch(err => console.error('[Audit] Failed to log bank update:', err));

    await cache.clearPattern('admin:applications:*');
    clearApplicationDetailCache(applicationId);

    return successResponse(res, result.message, result);
  } catch (error) {
    return errorResponse(res, error.message || 'Failed to update bank details', 400);
  }
};

/**
 * Admin: Face Match - Compare selfie with KYC photo
 */
exports.faceMatch = async (req, res) => {
  try {
    const { applicationId } = req.params;

    if (!staffRoleAllowed(req, SELFIE_STAFF_ROLES)) {
      return errorResponse(res, 'Unauthorized action', 403);
    }

    const result = await kycService.performFaceMatch(applicationId);

    await logAdminActivity(
      req.user.id,
      'FACE_MATCH_VERIFICATION',
      'tbl_selfie_uploads',
      applicationId,
      null,
      { status: 'pending' },
      { status: result.isMatch ? 'matched' : 'not_matched', score: result.matchScore }
    ).catch(err => console.error('[Audit] Failed to log face match:', err));

    await clearCache(req.user.id);
    if (result?.userId) await clearCache(result.userId);
    await cache.clearPattern('admin:applications:*');
    clearApplicationDetailCache(applicationId);

    const db = require('../../../config/database');
    const loanApp = await db.select('tbl_loan_applications', 'user_id', 'id = ?', [applicationId]);
    const responsePayload = await attachBreAfterStaffVerification(
      applicationId,
      loanApp?.user_id,
      result
    );
    const breMsg = responsePayload.breAutoEvaluation?.ran
      ? ' BRE credit decision completed automatically.'
      : '';

    return successResponse(res, `${result.message}${breMsg}`, responsePayload);
  } catch (error) {
    return errorResponse(res, error.message || 'Face Match Failed', 400);
  }
};

/**
 * Admin: Liveness Check - Verify selfie is from a living person
 */
exports.livenessCheck = async (req, res) => {
  try {
    const { applicationId } = req.params;

    if (!staffRoleAllowed(req, SELFIE_STAFF_ROLES)) {
      return errorResponse(res, 'Unauthorized action', 403);
    }

    const result = await kycService.performLivenessCheck(applicationId);

    await logAdminActivity(
      req.user.id,
      'LIVENESS_CHECK_VERIFICATION',
      'tbl_selfie_uploads',
      applicationId,
      null,
      { liveness: 'pending' },
      { status: result.isLive ? 'success' : 'failed', score: result.livenessScore }
    ).catch(err => console.error('[Audit] Failed to log liveness check:', err));

    await clearCache(req.user.id);
    if (result?.userId) await clearCache(result.userId);
    await cache.clearPattern('admin:applications:*');
    clearApplicationDetailCache(applicationId);

    const db = require('../../../config/database');
    const loanApp = await db.select('tbl_loan_applications', 'user_id', 'id = ?', [applicationId]);
    const responsePayload = await attachBreAfterStaffVerification(
      applicationId,
      loanApp?.user_id,
      result
    );
    const breMsg = responsePayload.breAutoEvaluation?.ran
      ? ' BRE credit decision completed automatically.'
      : '';

    return successResponse(res, `${result.message}${breMsg}`, responsePayload);
  } catch (error) {
    return errorResponse(res, error.message || 'Liveness Check Failed', 400);
  }
};

/**
 * Admin: Manual e-mandate verification (staff remark-gated, no Digitap call)
 * Until Digitap verification is live — moves case to payment_pending for Disbursal Sheet.
 */
exports.manualVerifyMandate = async (req, res) => {
  try {
    const { applicationId } = req.params;
    const { remark } = req.body || {};

    const allowedRoles = ['admin', 'super_admin', 'operations', 'operations_manager', 'credit_manager', 'underwriter'];
    if (!staffRoleAllowed(req, allowedRoles)) {
      return errorResponse(res, 'Unauthorized action', 403);
    }

    if (!remark || String(remark).trim().length < 10) {
      return errorResponse(res, 'A remark of at least 10 characters is required', 400);
    }

    const mandateService = require('../services/mandateService');
    const result = await mandateService.manualVerifyMandate(applicationId, req.user.id, remark);

    await logAdminActivity(
      req.user.id,
      'MANUAL_MANDATE_VERIFICATION',
      'tbl_mandate_registrations',
      applicationId,
      null,
      { status: 'pending' },
      { status: 'manually_verified', remark: String(remark).trim() }
    ).catch((err) => console.error('[Audit] Failed to log manual mandate verification:', err));

    await clearCache(req.user.id);
    if (result?.userId) await clearCache(result.userId);
    await cache.clearPattern('admin:applications:*');
    clearApplicationDetailCache(applicationId);

    return successResponse(res, result.message || 'e-Mandate manually verified', result);
  } catch (error) {
    return errorResponse(res, error.message || 'Manual e-mandate verification failed', 400);
  }
};

/**
 * Admin: Initiate NACH/UPI Mandate for an application
 */
exports.initiateMandate = async (req, res) => {
  try {
    const { applicationId } = req.params;
    const { mandate_type = 'NACH', auth_mode, forceNew } = req.body || {};

    const application = await db.select(TABLES.LOAN_APPLICATIONS, 'id, user_id, application_status', 'id = ?', [applicationId]);
    if (!application) {
      return errorResponse(res, 'Application not found', 404);
    }

    const allowedRoles = ['admin', 'super_admin', 'operations', 'operations_manager', 'credit_manager', 'underwriter'];
    const isStaff = staffRoleAllowed(req, allowedRoles);
    const customerUserId = req.user?.userId || req.user?.id;
    const isOwner = req.user && Number(application.user_id) === Number(customerUserId);

    if (!isStaff && !isOwner) {
      return errorResponse(res, 'Unauthorized action', 403);
    }

    const mandateService = require('../services/mandateService');
    const result = await mandateService.initiateMandateAfterEsign(applicationId, mandate_type, {
      adminId: isStaff ? req.user?.id : null,
      userId: isOwner ? customerUserId : application.user_id,
      role: req.user?.role_code || req.user?.role,
      authMode: auth_mode,
      forceNew: forceNew === true || forceNew === 1 || forceNew === '1' || forceNew === 'true',
    });

    if (result.success) {
      await clearCache(req.user.id);
      if (result?.userId || result?.data?.userId) await clearCache(result.userId || result.data.userId);
      await cache.clearPattern('admin:applications:*');

      return successResponse(res, `${mandate_type} Mandate initiated successfully`, result);
    }

    const reason = String(result.reason || '');
    const plainByReason = {
      no_bank_details:
        'Add and verify your bank account before setting up eMandate.',
      no_reusable_mandate_for_current_bank:
        'Your previous auto-debit cannot be reused for this bank account. Please set up eMandate again.',
    };
    let plain =
      plainByReason[reason] ||
      (reason.toLowerCase().includes('not verified')
        ? 'Verify your bank account (₹1 check) before setting up eMandate.'
        : null) ||
      result.message ||
      (reason
        ? 'Could not start eMandate. Please try again or contact support.'
        : 'Could not start eMandate. Please try again.');
    // Never echo raw machine codes to customers
    if (plain === reason || /^[a-z0-9_]+$/i.test(plain) && plain.includes('_')) {
      plain = 'Could not start eMandate. Please try again or contact support.';
    }
    return errorResponse(res, plain, 400);
  } catch (error) {
    return errorResponse(res, error.message || 'Failed to initiate mandate', 400);
  }
};

/**
 * Admin: Resend existing Easebuzz eNACH mandate authorization link (email/SMS)
 */
exports.resendMandateAuthLink = async (req, res) => {
  try {
    const { applicationId } = req.params;
    const allowedRoles = ['admin', 'super_admin', 'operations', 'operations_manager', 'credit_manager', 'underwriter'];
    if (!staffRoleAllowed(req, allowedRoles)) {
      return errorResponse(res, 'Unauthorized action', 403);
    }

    const mandateService = require('../services/mandateService');
    const result = await mandateService.resendMandateAuthLink(applicationId);
    await clearCache(req.user.id);
    if (result?.userId) await clearCache(result.userId);
    await cache.clearPattern('admin:applications:*');
    return successResponse(res, 'Mandate authorization link re-sent to customer', result);
  } catch (error) {
    return errorResponse(res, error.message || 'Failed to resend mandate link', 400);
  }
};

/**
 * Get Mandate Status for an application (owner or staff)
 */
exports.getMandateStatus = async (req, res) => {
  try {
    const { applicationId } = req.params;

    const application = await db.select(TABLES.LOAN_APPLICATIONS, 'id, user_id', 'id = ?', [applicationId]);
    if (!application) {
      return errorResponse(res, 'Application not found', 404);
    }

    const allowedRoles = ['admin', 'super_admin', 'operations', 'operations_manager', 'credit_manager', 'underwriter'];
    const isStaff = staffRoleAllowed(req, allowedRoles);
    const customerUserId = req.user?.userId || req.user?.id;
    const isOwner = req.user && Number(application.user_id) === Number(customerUserId);

    if (!isStaff && !isOwner) {
      return errorResponse(res, 'Unauthorized action', 403);
    }

    const mandateService = require('../services/mandateService');
    let mandate = await mandateService.getMandateByApplication(applicationId);

    if (!mandate) {
      return successResponse(res, 'No mandate found', { status: 'none' });
    }

    try {
      mandate = await mandateService.refreshMandateStatus(applicationId) || mandate;
    } catch (refreshError) {
      console.warn('[MandateStatus] Easebuzz refresh deferred:', refreshError.message);
    }
    return successResponse(res, 'Mandate status fetched', mandate);
  } catch (error) {
    return errorResponse(res, error.message || 'Failed to fetch mandate status', 400);
  }
};

/**
 * Employment Verification (UAN)
 */
exports.verifyEmployment = async (req, res, next) => {
  try {
    const { applicationId } = req.params;
    const { type, identifier, uan_history, force_refresh, forceRefresh } = req.body;

    const allowedRoles = ['admin', 'super_admin', 'telecaller', 'operations', 'credit_manager', 'underwriter'];
    if (!staffRoleAllowed(req, allowedRoles)) {
      return errorResponse(res, 'Unauthorized action', 403);
    }

    if (!identifier) {
      return errorResponse(res, 'UAN or mobile number is required', 400);
    }

    const lookupType = String(type || 'UAN').toUpperCase() === 'MOBILE' ? 'MOBILE' : 'UAN';
    const digits = String(identifier).replace(/\D/g, '');
    const isForceRefresh = Boolean(force_refresh || forceRefresh);

    let result;
    if (lookupType === 'MOBILE') {
      const mobile = digits.length >= 10 ? digits.slice(-10) : digits;
      if (!/^\d{10}$/.test(mobile)) {
        return errorResponse(res, 'Mobile must be a valid 10-digit number', 400);
      }
      result = await kycService.verifyEmployment(applicationId, 'MOBILE', mobile, uan_history, { forceRefresh: isForceRefresh });
    } else {
      if (!/^\d{12}$/.test(digits)) {
        return errorResponse(res, 'UAN must be exactly 12 digits', 400);
      }
      result = await kycService.verifyEmployment(applicationId, 'UAN', digits, uan_history, { forceRefresh: isForceRefresh });
    }

    await logAdminActivity(
      req.user.id,
      'VERIFY_EMPLOYMENT',
      'tbl_uan_verifications',
      applicationId,
      result.data?.user_id || null,
      null,
      { type: lookupType, identifier, moonlighting_detected: result.moonlightingDetected }
    ).catch(err => console.error('[Audit] Failed to log employment verification:', err));

    await cache.clearPattern('admin:applications:*');
    clearApplicationDetailCache(applicationId);

    return successResponse(res, result.message, result);
  } catch (error) {
    const rawStatus = Number(error.status);
    let httpStatus = 400;
    if (rawStatus === 503 || error.code === 'DIGITAP_EMPLOYMENT_CIRCUIT_OPEN' || error.code === 'DIGITAP_EMPLOYMENT_SOURCE_BUSY') {
      httpStatus = 503;
    } else if (rawStatus >= 400 && rawStatus < 600 && rawStatus !== 200) {
      httpStatus = rawStatus === 505 ? 503 : 400;
    }

    console.warn(
      '[KYC] Employment verification failed',
      JSON.stringify({
        http_response_code: error.status ?? httpStatus,
        result_code: error.result_code ?? null,
        request_id: error.requestId || null,
        message: error.message || null,
        code: error.code || null,
      })
    );

    let clientMessage = error.message || 'Employment verification failed';
    if (
      httpStatus === 503 ||
      error.code === 'DIGITAP_EMPLOYMENT_CIRCUIT_OPEN' ||
      error.code === 'DIGITAP_EMPLOYMENT_SOURCE_BUSY' ||
      /source is busy|busy or unavailable/i.test(clientMessage)
    ) {
      clientMessage = 'EPFO / Digitap source is currently busy or unavailable. Please wait a few moments and try again.';
    }

    return errorResponse(
      res,
      clientMessage,
      httpStatus,
      error.requestId || error.result_code
        ? { request_id: error.requestId || null, result_code: error.result_code ?? null }
        : null
    );
  }
};

/**
 * Professional Verification
 */
exports.verifyProfessional = async (req, res, next) => {
  try {
    const { applicationId, idType } = req.params;
    const profData = req.body;

    const allowedRoles = ['admin', 'super_admin', 'telecaller', 'operations', 'credit_manager', 'underwriter'];
    if (!staffRoleAllowed(req, allowedRoles)) {
      return errorResponse(res, 'Unauthorized action', 403);
    }

    const result = await kycService.verifyProfessional(applicationId, idType, profData);

    await logAdminActivity(
      req.user.id,
      'VERIFY_PROFESSIONAL',
      'tbl_professional_verifications',
      applicationId,
      result.data?.user_id || null,
      null,
      { idType, membership_number: profData.membership_number || profData.identifier }
    ).catch(err => console.error('[Audit] Failed to log professional verification:', err));

    await cache.clearPattern('admin:applications:*');

    return successResponse(res, result.message, result);
  } catch (error) {
    return errorResponse(res, error.message || 'Professional verification failed', 400);
  }
};

/**
 * Public passwordless Magic Selfie Token Validation
 */
exports.magicVerifyToken = async (req, res) => {
  try {
    const { token } = req.query;
    if (!token) {
      return errorResponse(res, 'Magic token is required', 400);
    }
    const result = await kycService.magicVerifyToken(token);
    return successResponse(res, 'Token validated successfully', result);
  } catch (error) {
    return errorResponse(res, error.message || 'Token verification failed', 400);
  }
};

/**
 * Public passwordless Magic Selfie Upload & Auto-verification
 */
exports.magicUploadSelfie = async (req, res) => {
  try {
    const { token, latitude, longitude } = req.body;
    const magicToken = token || req.query.token;

    if (!magicToken) {
      return errorResponse(res, 'Magic token is required', 400);
    }

    if (!req.file) {
      return errorResponse(res, 'Selfie image file is required', 400);
    }

    const geo = {
      latitude: latitude ? parseFloat(latitude) : null,
      longitude: longitude ? parseFloat(longitude) : null
    };

    const result = await kycService.magicUploadSelfie(magicToken, req.file, geo);
    if (result?.applicationId) {
      clearApplicationDetailCache(result.applicationId);
    }
    return successResponse(res, result.message || 'Selfie uploaded successfully', result);
  } catch (error) {
    return errorResponse(res, error.message || 'Failed to upload selfie via magic link', 400);
  }
};
