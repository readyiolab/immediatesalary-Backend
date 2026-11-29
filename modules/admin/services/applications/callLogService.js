const {
  db, moment, TABLES, APPLICATION_STATUS, logAdminActivity, logAdminActivityBatch,
  calculateLoanDetails, formatPagination, ledgerService, rabbitmqService, eventService,
  sendDisbursementEmail, sendLoanDisbursedEmail, maskMobile, maskPAN, maskAccountNumber,
  MESSAGE_TYPES, queryLib,
} = require('../shared/shared');
const {
  crypto, path, productService, redis, enrichSelfieRecord, enrichKycRecord, enrichMediaField,
  normalizeEmail, assertPersonalEmailAvailableForUser, resolveApplicationRef, clearCache,
  assignLeadIds, assignLoanAccountNumber, shouldIssueLoanAccount, autoAssignCreditManagers,
  assignCreditManager, canFillApplication, s3Service, validateUploadFile, resolveAudioMime,
  repeatCustomerExists, REPEAT_CUSTOMER_EXISTS, REPEAT_CUSTOMER_FILTER_EXISTS, REPEAT_FILTER_HINT,
  ADMIN_DOC_COLUMNS, ADMIN_LOAN_APP_COLUMNS,
} = require('../shared/loanShared');
const {
  APP_DETAIL_L1, APP_DETAIL_TTL_MS, APP_DETAIL_REDIS_TTL_SEC,
  STATUS_COUNTS_L1, STATUS_COUNTS_TTL_MS,
  ROLE_VIEW_STATUSES_L1, ROLE_VIEW_STATUSES_TTL_MS,
  appDetailCacheKey, clearApplicationDetailCache,
} = require('./applicationCache');
const { normalizeIndianMobile } = require('../../../../utils/common/helpers');

const hasRecording = (row) => Boolean(row?.recording_key || row?.recording_url);

/** Accepts datetime-local ("YYYY-MM-DDTHH:mm") or any moment-parsable value; null when empty/invalid. */
function normalizeFollowUpDate(value) {
  if (!value) return null;
  const m = moment(value, [moment.ISO_8601, 'YYYY-MM-DDTHH:mm', 'YYYY-MM-DD HH:mm:ss', 'YYYY-MM-DD'], true);
  return m.isValid() ? m.format('YYYY-MM-DD HH:mm:ss') : null;
}

module.exports = {
  async logCall(adminId, applicationRef, status, remarks, followUpDate = null, referenceId = null, recordingFile = null, recordingMeta = null) {
    const applicationId = await resolveApplicationRef(applicationRef);
    const application = await db.select(TABLES.LOAN_APPLICATIONS, 'user_id', 'id = ?', [applicationId]);
    if (!application) throw new Error('Application not found');

    let recordingUrl = null;
    let recordingKey = null;

    const directKey = recordingMeta?.recordingKey || recordingMeta?.recording_key || null;
    const directUrl = recordingMeta?.recordingUrl || recordingMeta?.recording_url || null;
    if (directKey) {
      try {
        recordingKey = s3Service.assertUserCanAccessObject(application.user_id, directKey);
        if (!String(recordingKey).includes('/call-recordings/')) {
          const e = new Error('Recording must be uploaded under call-recordings');
          e.statusCode = 400;
          throw e;
        }
        recordingUrl = directUrl || s3Service.getPublicUrl(recordingKey);
      } catch (err) {
        const e = new Error(err.message || 'Invalid call recording file');
        e.statusCode = err.statusCode || 400;
        throw e;
      }
    } else if (recordingFile?.buffer) {
      if (!recordingFile.mimetype || recordingFile.mimetype === 'application/octet-stream') {
        recordingFile.mimetype = resolveAudioMime(recordingFile.originalname, recordingFile.mimetype) || 'audio/mpeg';
      }
      validateUploadFile('call-recordings', recordingFile);
      const uploaded = await s3Service.uploadBuffer(recordingFile.buffer, {
        userId: application.user_id,
        category: 'call-recordings',
        originalName: recordingFile.originalname || 'call-recording.mp3',
        contentType: recordingFile.mimetype,
        cacheControl: 'private, max-age=0',
      });
      recordingUrl = uploaded.url || null;
      recordingKey = uploaded.key || null;
    }

    const insertResult = await db.insert(TABLES.CALL_LOGS, {
      admin_id: adminId,
      user_id: application.user_id,
      application_id: applicationId,
      reference_id: referenceId || null,
      call_status: status,
      remarks,
      recording_url: recordingUrl,
      recording_key: recordingKey,
    });

    await db.queryAll(`
        UPDATE ${TABLES.LOAN_APPLICATIONS} 
        SET last_call_at = NOW(), 
            last_call_status = ?, 
            call_attempts = call_attempts + 1,
            follow_up_date = COALESCE(?, follow_up_date),
            first_contact_at = COALESCE(first_contact_at, NOW()),
            application_started_at = COALESCE(application_started_at, NOW()),
            locked_by = NULL,
            locked_at = NULL
        WHERE id = ?
    `, [status, normalizeFollowUpDate(followUpDate), applicationId]);

    const playableUrl = recordingKey
      ? s3Service.resolveAccessibleUrl(recordingKey, { category: 'call-recordings' })
      : recordingUrl;

    return {
      success: true,
      callId: insertResult.insertId,
      recording_url: playableUrl || null,
      recording_key: recordingKey || null,
    };
  },

  async verifyCustomerReference(adminId, applicationRef, { referenceId, status = 'verified', remarks = '', recordingFile = null, recordingKey = null, recordingUrl = null, actorRole = null }) {
    const applicationId = await resolveApplicationRef(applicationRef);
    const application = await db.select(
      TABLES.LOAN_APPLICATIONS,
      'id, user_id, application_status, esign_status, esign_completed_at, mandate_status',
      'id = ?',
      [applicationId]
    );
    if (!application) throw new Error('Application not found');

    const role = String(actorRole || '').toLowerCase();
    const appStatus = String(application.application_status || '').toLowerCase();
    if (role === 'super_admin' || role === 'org_admin' || role === 'admin') {
      if (['rejected', 'offer_rejected'].includes(appStatus)) {
        const err = new Error('Cannot verify reference: this case was rejected.');
        err.statusCode = 403;
        throw err;
      }
    } else {
      const mStatus = String(application.mandate_status || '').toLowerCase();
      const esignStatus = String(application.esign_status || '').toLowerCase();
      if (
        ['registered', 'completed', 'active', 'success'].includes(mStatus) ||
        esignStatus === 'completed' ||
        Boolean(application.esign_completed_at) ||
        ['mandate_completed', 'payment_pending', 'disbursed', 'closed', 'defaulted'].includes(appStatus)
      ) {
        const lockReason = ['registered', 'completed', 'active', 'success'].includes(mStatus) ? 'e-mandate' : 'e-sign';
        const err = new Error(`Cannot verify reference: Customer has completed ${lockReason}. The case is permanently locked against all modifications.`);
        err.statusCode = 403;
        throw err;
      }
    }

    const reference = await db.select(
      TABLES.REFERENCE_DETAILS,
      '*',
      'id = ? AND user_id = ?',
      [referenceId, application.user_id]
    );
    if (!reference) throw new Error('Reference not found for this customer');

    const outcome = String(status).toLowerCase() === 'failed' ? 'failed' : 'verified';
    const call = await this.logCall(
      adminId,
      applicationId,
      outcome === 'verified' ? 'connected' : 'not_reachable',
      remarks || `Reference ${outcome}: ${reference.reference_name}`,
      null,
      reference.id,
      recordingFile || null,
      { recordingKey, recordingUrl }
    );

    await db.update(
      TABLES.REFERENCE_DETAILS,
      {
        verification_status: outcome,
        verified_at: outcome === 'verified' ? new Date() : null,
        verified_by: adminId,
        verification_call_id: call.callId || null,
        auto_verified: 0,
        verification_source_application_id: null,
      },
      'id = ?',
      [reference.id]
    );

    const { recomputeCustomerReferenceStatus } = require('../../../loan/services/application/reloanCarryForwardService');
    const customerStatus = await recomputeCustomerReferenceStatus(application.user_id, applicationId);

    clearApplicationDetailCache(applicationId);

    return {
      success: true,
      reference_id: reference.id,
      verification_status: outcome,
      customer_verification_status: customerStatus,
      recording_url: call.recording_url || null,
      recording_key: call.recording_key || null,
      call_id: call.callId || null,
    };
  },

  async getCallLogs(applicationId) {
    try {
      const logs = await db.queryAll(
        `SELECT cl.id, cl.admin_id, cl.user_id, cl.application_id, cl.reference_id, cl.call_status, cl.remarks,
                cl.recording_url, cl.recording_key, cl.created_at, a.full_name AS admin_name, a.role_id,
                COALESCE(r.role_name, a.role) AS role_name, rd.reference_name
         FROM ${TABLES.CALL_LOGS} cl
         LEFT JOIN ${TABLES.ADMINS} a ON cl.admin_id = a.id
         LEFT JOIN ${TABLES.ROLES} r ON r.id = a.role_id
         LEFT JOIN ${TABLES.REFERENCE_DETAILS} rd ON rd.id = cl.reference_id
         WHERE cl.application_id = ?
         ORDER BY cl.created_at DESC
         LIMIT 200`,
        [applicationId]
      );
      return (logs || []).map((log) => {
        const stored = log.recording_key || log.recording_url;
        return {
          ...log,
          recording_url: stored
            ? s3Service.resolveAccessibleUrl(stored, { category: 'call-recordings' })
            : null,
        };
      });
    } catch (err) {
      console.error('[getCallLogs]', applicationId, err.message);
      return [];
    }
  },

  /**
   * Attach playable recording_url onto reference rows (via verification_call_id or latest call for that ref).
   */
  async enrichReferencesWithRecordings(references = []) {
    const list = Array.isArray(references) ? references : [];
    if (!list.length) return list;

    const callIds = [
      ...new Set(
        list
          .map((r) => Number(r.verification_call_id))
          .filter((id) => Number.isFinite(id) && id > 0)
      ),
    ];
    const allRefIds = [
      ...new Set(
        list
          .flatMap((r) => [Number(r.id), Number(r.source_reference_id)])
          .filter((id) => Number.isFinite(id) && id > 0)
      ),
    ];
    const sourceAppIds = [
      ...new Set(
        list
          .map((r) => Number(r.verification_source_application_id))
          .filter((id) => Number.isFinite(id) && id > 0)
      ),
    ];
    const leadIdByAppId = {};
    if (sourceAppIds.length) {
      const apps = await db.queryAll(
        `SELECT id, lead_id FROM ${TABLES.LOAN_APPLICATIONS}
         WHERE id IN (${sourceAppIds.map(() => '?').join(',')})`,
        sourceAppIds
      );
      (apps || []).forEach((app) => {
        leadIdByAppId[Number(app.id)] = app.lead_id;
      });
    }

    const byCallId = {};
    const byRefId = {};

    if (callIds.length) {
      const rows = await db.queryAll(
        `SELECT id, reference_id, recording_key, recording_url
         FROM ${TABLES.CALL_LOGS}
         WHERE id IN (${callIds.map(() => '?').join(',')})`,
        callIds
      );
      (rows || []).forEach((row) => {
        byCallId[Number(row.id)] = row;
      });
    }

    if (allRefIds.length) {
      const rows = await db.queryAll(
        `SELECT cl.id, cl.reference_id, cl.recording_key, cl.recording_url
         FROM ${TABLES.CALL_LOGS} cl
         INNER JOIN (
           SELECT reference_id, MAX(id) AS max_id
           FROM ${TABLES.CALL_LOGS}
           WHERE reference_id IN (${allRefIds.map(() => '?').join(',')})
             AND (
               (recording_key IS NOT NULL AND TRIM(recording_key) != '')
               OR (recording_url IS NOT NULL AND TRIM(recording_url) != '')
             )
           GROUP BY reference_id
         ) latest ON latest.max_id = cl.id`,
        allRefIds
      );
      (rows || []).forEach((row) => {
        byRefId[Number(row.reference_id)] = row;
      });
    }

    const directCalls = list.map((ref) => {
      const fromVerification =
        (ref.verification_call_id && byCallId[Number(ref.verification_call_id)]) || null;
      if (hasRecording(fromVerification)) return fromVerification;
      return byRefId[Number(ref.id)] || byRefId[Number(ref.source_reference_id)] || fromVerification;
    });

    // Verified references copied by the old "use previous" flow lost their call link; their
    // recording still sits on the earlier lead under a reference with the same mobile.
    const byUserMobile = {};
    const bySourceAppMobile = {};
    const recordingLeadByAppId = {};
    const needsRecordingFallback = list.filter(
      (ref, idx) =>
        ref.verification_status === 'verified' && ref.user_id && !hasRecording(directCalls[idx])
    );
    if (needsRecordingFallback.length) {
      const userIds = [...new Set(needsRecordingFallback.map((ref) => Number(ref.user_id)))];
      const rows = await db.queryAll(
        `SELECT rd.user_id, rd.reference_mobile, cl.id, cl.application_id, cl.reference_id,
                cl.recording_key, cl.recording_url
         FROM ${TABLES.CALL_LOGS} cl
         INNER JOIN ${TABLES.REFERENCE_DETAILS} rd ON rd.id = cl.reference_id
         WHERE rd.user_id IN (${userIds.map(() => '?').join(',')})
           AND (
             (cl.recording_key IS NOT NULL AND TRIM(cl.recording_key) != '')
             OR (cl.recording_url IS NOT NULL AND TRIM(cl.recording_url) != '')
           )
         ORDER BY cl.id DESC
         LIMIT 500`,
        userIds
      );
      (rows || []).forEach((row) => {
        const key = `${row.user_id}:${normalizeIndianMobile(row.reference_mobile)}`;
        if (!byUserMobile[key]) byUserMobile[key] = row;
      });

      const sourceAppIdsForFallback = [
        ...new Set(
          needsRecordingFallback
            .map((ref) => Number(ref.verification_source_application_id))
            .filter((id) => Number.isFinite(id) && id > 0)
        ),
      ];
      if (sourceAppIdsForFallback.length) {
        const sourceRows = await db.queryAll(
          `SELECT rd.reference_mobile, cl.id, cl.application_id, cl.reference_id,
                  cl.recording_key, cl.recording_url
           FROM ${TABLES.CALL_LOGS} cl
           INNER JOIN ${TABLES.REFERENCE_DETAILS} rd ON rd.id = cl.reference_id
           WHERE cl.application_id IN (${sourceAppIdsForFallback.map(() => '?').join(',')})
             AND (
               (cl.recording_key IS NOT NULL AND TRIM(cl.recording_key) != '')
               OR (cl.recording_url IS NOT NULL AND TRIM(cl.recording_url) != '')
             )
           ORDER BY cl.id DESC
           LIMIT 500`,
          sourceAppIdsForFallback
        );
        (sourceRows || []).forEach((row) => {
          const key = `${Number(row.application_id)}:${normalizeIndianMobile(row.reference_mobile)}`;
          if (!bySourceAppMobile[key]) bySourceAppMobile[key] = row;
        });
      }

      const recordingAppIds = [
        ...new Set(
          [...Object.values(byUserMobile), ...Object.values(bySourceAppMobile)]
            .map((row) => Number(row.application_id))
            .filter((id) => Number.isFinite(id) && id > 0)
        ),
      ];
      if (recordingAppIds.length) {
        const apps = await db.queryAll(
          `SELECT id, lead_id FROM ${TABLES.LOAN_APPLICATIONS}
           WHERE id IN (${recordingAppIds.map(() => '?').join(',')})`,
          recordingAppIds
        );
        (apps || []).forEach((app) => {
          recordingLeadByAppId[Number(app.id)] = app.lead_id;
        });
      }
    }

    return list.map((ref, idx) => {
      const verificationSourceLeadId =
        leadIdByAppId[Number(ref.verification_source_application_id)] || null;
      let fromCall = directCalls[idx];
      let recordingFromLeadId = null;
      if (!hasRecording(fromCall) && ref.verification_status === 'verified' && ref.user_id) {
        const mobileKey = normalizeIndianMobile(ref.reference_mobile);
        const match =
          byUserMobile[`${ref.user_id}:${mobileKey}`] ||
          (ref.verification_source_application_id
            ? bySourceAppMobile[`${Number(ref.verification_source_application_id)}:${mobileKey}`]
            : null);
        if (match) {
          fromCall = match;
          recordingFromLeadId = recordingLeadByAppId[Number(match.application_id)] || null;
        }
      }

      if (!fromCall) {
        return {
          ...ref,
          recording_url: ref.recording_url || null,
          verification_source_lead_id: verificationSourceLeadId,
          recording_from_lead_id: null,
        };
      }
      const stored = fromCall.recording_key || fromCall.recording_url;
      const resolved = stored
        ? s3Service.resolveAccessibleUrl(stored, { category: 'call-recordings' })
        : null;
      return {
        ...ref,
        recording_url: resolved || ref.recording_url || null,
        verification_source_lead_id: verificationSourceLeadId,
        recording_from_lead_id: recordingFromLeadId,
      };
    });
  },
};
