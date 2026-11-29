const db = require('../../../config/database');
const { generateUUID, maskAadhaar, getDbTimestamp } = require('../../../utils/common/helpers');
const { digiLockerService } = require('../../../services/bank/externalApiService');
const digioService = require('../../../services/kyc/digioService');
const digitapPanAadhaarLinkService = require('../../../services/kyc/digitapPanAadhaarLinkService');
const digitapDigilockerService = require('../../../services/kyc/digitapDigilockerService');
const digitapPennyDropService = require('../../../services/payment/digitapPennyDropService');
const digitapFaceService = require('../../../services/kyc/digitapFaceService');
const digitapEmploymentService = require('../../../services/kyc/digitapEmploymentService');
const s3Service = require('../../../services/infra/s3Service');
const { enrichSelfieRecord } = require('../../../utils/loan/mediaDisplay');
const {
  updateApplicationStep,
  carryForwardVerifiedEkyc,
  STEP_STATUS,
} = require('../../loan/services/application/loanService');
const { sendDigiLockerLinkEmail } = require('../../../services/notification/notificationService');
const moment = require('moment');
const crypto = require('crypto');
const config = require('../../../config/dotenvConfig');
const { getBankErrorDescription } = require('../../../utils/loan/bankErrorCodes');

// ==========================================
// CONSTANTS
// ==========================================
const TABLES = require('../../../config/tables');
const { bindAadhaarHash, digioReferenceId, publicLoanRef } = require('../../../utils/identity/customerIdentity');

// In-flight deduplication to prevent parallel duplicate calls to EPFO/Digitap
const IN_FLIGHT_EMPLOYMENT_VERIFICATIONS = new Map();

/** Fetch image bytes from S3 (signed) or HTTPS URL for Digio APIs */
async function fetchImageBuffer(urlOrKey) {
  if (!urlOrKey) throw new Error('Image URL is required');
  if (s3Service.isS3Url(urlOrKey) || s3Service.isAllowedStorageKey(s3Service.resolveObjectKey(urlOrKey))) {
    const { buffer } = await s3Service.getObjectBuffer(urlOrKey);
    if (!buffer || !Buffer.isBuffer(buffer)) {
      throw new Error('Failed to load image from storage');
    }
    return buffer;
  }
  const axios = require('axios');
  const response = await axios.get(urlOrKey, { responseType: 'arraybuffer', timeout: 30000 });
  return Buffer.from(response.data);
}

const KYC_TYPE = {
  DIGILOCKER: 'digilocker',
  DIGIO: 'digio',
  DIGITAP: 'digitap',
};

const VERIFICATION_STATUS = {
  PENDING: 'pending',
  VERIFIED: 'verified',
  FAILED: 'failed',
  EXPIRED: 'expired'
};

// In-flight sync deduplication & cooldown to protect against rapid polling & concurrent requests
const inFlightSyncs = new Set();
const lastSyncTimestamp = new Map();
const DIGILOCKER_SYNC_COOLDOWN_MS = 10000;

const FACE_MATCH_STATUS = {
  PENDING: 'pending',
  MATCHED: 'matched',
  NOT_MATCHED: 'not_matched',
  FAILED: 'failed'
};

const FACE_MATCH_THRESHOLD = 85;

/**
 * Map Digio verifyUan response → employment_history + moonlighting_detected.
 * Digio payloads vary (result / data / employment_history at top level).
 */
function mapDigioUanResponse(raw = {}, fallbackUan = null, requestId = null) {
  const root = raw && typeof raw === 'object' ? raw : {};
  const nested =
    (root.result && typeof root.result === 'object' ? root.result : null) ||
    (root.data && typeof root.data === 'object' ? root.data : null) ||
    root;

  let history = [];
  if (Array.isArray(nested.employment_history)) {
    history = nested.employment_history;
  } else if (Array.isArray(nested.uan_history)) {
    history = nested.uan_history;
  } else if (Array.isArray(root.employment_history)) {
    history = root.employment_history;
  } else if (nested.uan_details && typeof nested.uan_details === 'object') {
    history = digitapEmploymentService.flattenEmploymentHistory(nested);
  }

  const normalized = (Array.isArray(history) ? history : [])
    .filter((h) => h && typeof h === 'object')
    .map((h) => ({
      uan: h.uan || nested.uan || fallbackUan || null,
      name: h.name || nested.name || nested.full_name || null,
      establishment_name:
        h.establishment_name || h.employer_name || h.company_name || h.establishment || null,
      establishment_id: h.establishment_id || null,
      member_id: h.member_id || null,
      date_of_joining: h.date_of_joining || h.doj || h.joining_date || null,
      date_of_exit: h.date_of_exit || h.doe || h.exit_date || '',
      leave_reason: h.leave_reason || '',
      employment_period_in_months: h.employment_period_in_months ?? null,
      employer_confidence_score: h.employer_confidence_score ?? null,
      epfo: h.epfo || null,
    }));

  const isOpen = (row) => {
    const exit = row.date_of_exit;
    return exit == null || String(exit).trim() === '' || String(exit).toLowerCase() === 'null';
  };
  const openJobs = normalized.filter(isOpen);
  let moonlighting = openJobs.length > 1 ? 1 : 0;
  if (!moonlighting && openJobs.length >= 1) {
    const names = openJobs
      .map((j) => String(j.establishment_name || '').trim().toLowerCase())
      .filter(Boolean);
    const unique = new Set(names);
    if (names.length > 1 && unique.size < names.length) moonlighting = 1;
  }
  if (!moonlighting && normalized.length > 1) {
    const byName = new Map();
    for (const row of normalized) {
      const key = String(row.establishment_name || '').trim().toLowerCase();
      if (!key) continue;
      if (!byName.has(key)) byName.set(key, []);
      byName.get(key).push(row);
    }
    for (const rows of byName.values()) {
      if (rows.length > 1 && rows.filter(isOpen).length > 1) {
        moonlighting = 1;
        break;
      }
    }
  }

  const verifiedUan =
    nested.uan ||
    root.uan ||
    (Array.isArray(nested.uan_list) ? nested.uan_list[0] : null) ||
    fallbackUan;

  const personName = nested.name || nested.full_name || normalized[0]?.name || null;
  const basic_details_by_uan = verifiedUan
    ? {
        [verifiedUan]: {
          name: personName,
          date_of_birth: nested.date_of_birth || nested.dob || null,
          gender: nested.gender || null,
          mobile: nested.mobile || null,
        },
      }
    : {};

  const openEmployer = openJobs[0] || normalized[0] || null;
  const summary = {
    is_employed: openJobs.length > 0,
    recent_employer_data: openEmployer
      ? {
          establishment_name: openEmployer.establishment_name,
          matching_uan: verifiedUan,
          date_of_joining: openEmployer.date_of_joining,
          date_of_exit: openEmployer.date_of_exit || null,
        }
      : null,
  };

  return {
    success: true,
    result_code: root.result_code || nested.result_code || 101,
    request_id: root.unique_request_id || root.request_id || requestId,
    uan: verifiedUan,
    employment_history: normalized,
    moonlighting_detected: moonlighting,
    summary,
    uan_list: verifiedUan ? [verifiedUan] : [],
    basic_details_by_uan,
    epfo_details: nested.epfo_details || root.epfo_details || null,
    name_dob_filtering_score: nested.name_dob_filtering_score ?? null,
    input_data: { uan: fallbackUan },
    raw: root,
  };
}

// ==========================================
// HELPER FUNCTIONS
// ==========================================

/**
 * Check if user has completed eligibility
 */
async function checkEligibilityCompleted(userId) {
  const profile = await db.select(TABLES.USER_PROFILES, '*', 'user_id = ?', [userId]);

  if (!profile || profile.eligibility_status !== 'eligible') {
    throw new Error('Please complete eligibility check first');
  }

  return profile;
}

/**
 * Check if KYC is already verified
 */
async function checkKYCNotVerified(userId) {
  const existingKYC = await db.select(
    TABLES.EKYC_VERIFICATIONS,
    '*',
    'user_id = ? AND verification_status = ?',
    [userId, VERIFICATION_STATUS.VERIFIED]
  );

  if (existingKYC) {
    throw new Error('eKYC already verified');
  }

  return existingKYC;
}

/**
 * Update KYC verification record
 */
async function updateKYCRecord(id, data) {
  return db.update(TABLES.EKYC_VERIFICATIONS, {
    ...data,
    updated_at: getDbTimestamp()
  }, 'id = ?', [id]);
}

/**
 * Log verification activity
 */
async function logVerificationAudit(userId, applicationId, moduleName, referenceId, action, wfStatus, reasonCode, details, actorType = 'SYSTEM', actorId = null) {
  try {
    await db.insert(TABLES.VERIFICATION_AUDIT_LOGS, {
      user_id: userId,
      application_id: applicationId,
      module: moduleName,
      reference_id: referenceId,
      action,
      workflow_status: wfStatus,
      reason_code: reasonCode,
      details: JSON.stringify(details),
      actor_type: actorType,
      actor_id: actorId,
      created_at: getDbTimestamp()
    });
  } catch (error) {
    console.error(`[AuditLog] Failed to log verification activity for ${moduleName}:`, error.message);
  }
}

/**
 * Simulate face matching (replace with actual API call)
 */
function simulateFaceMatch() {
  const score = Math.random() * 30 + 70; // 70-100 range
  const isMatched = score > FACE_MATCH_THRESHOLD;
  return { score: parseFloat(score.toFixed(2)), isMatched };
}

/**
 * Normalize Aadhaar address payload from DigiO/DigiLocker into profile-ready fields.
 */
function normalizeAadhaarAddress(rawAddress) {
  if (!rawAddress) return null;

  // Accept plain string fallback
  if (typeof rawAddress === 'string') {
    const cleaned = rawAddress.trim();
    return cleaned ? { fullAddress: cleaned, street: cleaned } : null;
  }

  const streetParts = [
    rawAddress.address_line1,
    rawAddress.address_line2,
    rawAddress.address,
    rawAddress.house,
    rawAddress.street,
    rawAddress.loc,
    rawAddress.landmark
  ]
    .filter(val => val !== null && val !== undefined && typeof val !== 'object' && String(val).trim() !== '')
    .map(val => String(val).trim());

  const city = rawAddress.dist || rawAddress.district || rawAddress.district_or_city || rawAddress.loc || rawAddress.city || rawAddress.po || rawAddress.vtc || null;
  const state = rawAddress.state || null;
  const pincode = rawAddress.pc || rawAddress.pincode || rawAddress.pin || null;

  const street = streetParts.join(', ').trim() || null;
  const fullAddress = [street, city, state, pincode].filter(Boolean).join(', ').trim() || null;

  return {
    street,
    city,
    state,
    pincode,
    fullAddress
  };
}

// ==========================================
// KYC SERVICE CLASS
// ==========================================

class KYCService {
  async checkApplicationNotTerminal(applicationId) {
    const app = await db.select('tbl_loan_applications', 'application_status', 'id = ?', [applicationId]);
    if (
      app &&
      ['rejected', 'offer_rejected', 'closed', 'disbursed'].includes(
        String(app.application_status || '').toLowerCase()
      )
    ) {
      throw new Error(
        `This application is in a terminal state (${String(app.application_status).replace(/_/g, ' ')}) and cannot be modified.`
      );
    }
  }

  /**
   * Initiate DigiLocker KYC (Digio when live; Digitap fallback). Method name kept for API compatibility.
   * Shared by admin Start Aadhaar and customer Start eKYC — do not fork DigiLocker logic.
   * @param {String|Number} applicationId - Internal application ID
   * @param {Object} [options]
   * @param {'admin'|'customer'} [options.initiatedBy='admin']
   * @param {Number|null} [options.actorId]
   * @param {boolean} [options.skipEmail=false] - Customer self-start opens URL in-app
   * @param {string|null} [options.redirectionUrl] - Per-request Digitap redirect override
   */
  async initiateDigioKYC(applicationId, options = {}) {
    const initiatedBy = options.initiatedBy === 'customer' ? 'customer' : 'admin';
    const actorId = options.actorId != null ? options.actorId : null;
    const skipEmail = options.skipEmail === true;
    const force = options.force === true;
    const redirectionUrl =
      options.redirectionUrl != null && String(options.redirectionUrl).trim()
        ? String(options.redirectionUrl).trim()
        : null;

    await this.checkApplicationNotTerminal(applicationId);
    const loanApp = await db.select('tbl_loan_applications', '*', 'id = ?', [applicationId]);
    if (!loanApp) throw new Error('Application not found');

    const userId = loanApp.user_id;
    const [user, profile, existingKYC, panRow] = await Promise.all([
      db.select('tbl_users', 'mobile, email', 'id = ?', [userId]),
      db.select(
        TABLES.USER_PROFILES,
        'full_name, personal_email, pancard, pancard_verified',
        'user_id = ?',
        [userId]
      ),
      db.select(
        TABLES.EKYC_VERIFICATIONS,
        'id, verification_status, verification_response, digio_request_id, digilocker_code, wf_source',
        'user_id = ? ORDER BY id DESC LIMIT 1',
        [userId]
      ),
      db.select(
        TABLES.PAN_VERIFICATIONS,
        'id, wf_status, pan_number',
        'user_id = ? ORDER BY id DESC LIMIT 1',
        [userId]
      ),
    ]);
    if (!user) throw new Error('User not found');

    const aadhaarVerified =
      existingKYC && String(existingKYC.verification_status || '').toLowerCase() === 'verified';
    const panSatisfied =
      Number(profile?.pancard_verified) === 1 ||
      String(panRow?.wf_status || '').toUpperCase() === 'VERIFIED';

    // Idempotency: fully complete DigiLocker (Aadhaar + PAN) — do not mint a new session unless forced
    if (!force && aadhaarVerified && panSatisfied) {
      const ekycStepCompleted = await carryForwardVerifiedEkyc(userId, loanApp.id).catch((err) => {
        console.error('[KYC] eKYC carry-forward failed:', err.message);
        return false;
      });
      let priorAccessUrl = null;
      try {
        const parsed =
          typeof existingKYC.verification_response === 'string'
            ? JSON.parse(existingKYC.verification_response)
            : existingKYC.verification_response;
        priorAccessUrl = parsed?.accessUrl || parsed?.kycUrl || null;
      } catch {
        /* ignore */
      }
      return {
        alreadyVerified: true,
        requestId: existingKYC.digio_request_id || existingKYC.digilocker_code || null,
        accessUrl: priorAccessUrl,
        kycUrl: priorAccessUrl,
        emailSent: false,
        emailTo: null,
        emailSkippedReason: 'already_verified',
        verificationStatus: 'verified',
        initiatedBy: existingKYC.wf_source === 'CUSTOMER' ? 'customer' : initiatedBy,
        message: 'eKYC already completed. Aadhaar and PAN are verified.',
        ekycStepCompleted,
        pennyDrop: null,
      };
    }

    const fullName = String(profile?.full_name || 'Customer').trim();
    const loanRef = digioReferenceId(loanApp, applicationId);
    const uid = `${loanRef}-${Date.now()}`.slice(0, 60);
    const customerEmail = String(user.email || profile?.personal_email || '').trim();
    const wfSource = initiatedBy === 'customer' ? 'CUSTOMER' : 'ADMIN';
    const initiatedAt = new Date().toISOString();

    const mobileDigits = String(user.mobile || '').replace(/\D/g, '');
    const mobile10 = /^[6-9]\d{9}$/.test(mobileDigits.slice(-10))
      ? mobileDigits.slice(-10)
      : '';
    const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail);
    // Digio customer_identifier: prefer mobile; email-only login can use email.
    if (!mobile10 && !emailOk) {
      const err = new Error(
        config.digioKycLiveEnabled
          ? 'Mobile or email required for Digio KYC. Update the customer profile and try again.'
          : 'Mobile or email required for DigiLocker. Update the customer profile and try again.'
      );
      err.code = config.digioKycLiveEnabled ? 'DIGIO_KYC_IDENTIFIER' : 'DIGITAP_DIGILOCKER_IDENTIFIER';
      err.statusCode = 400;
      throw err;
    }
    // Digitap DigiLocker path still needs mobile (legacy API).
    if (!config.digioKycLiveEnabled && !mobile10) {
      const err = new Error(
        'Mobile number required for DigiLocker. Update the customer mobile (10-digit Indian number) and try again.'
      );
      err.code = 'DIGITAP_DIGILOCKER_MOBILE';
      err.statusCode = 400;
      throw err;
    }

    if (config.digioKycLiveEnabled) {
      if (!config.digioConfigured) {
        const err = new Error(
          'Digio KYC is not configured. Set DIGIO_CLIENT_ID and DIGIO_CLIENT_SECRET.'
        );
        err.statusCode = 503;
        throw err;
      }

      const returnUrl =
        redirectionUrl ||
        `${String(process.env.FRONTEND_URL || 'https://loan.immediatesalary.com').split(',')[0].trim().replace(/\/$/, '')}/dashboard?digilocker=success`;

      const digioIdentifier = mobile10 || customerEmail;
      const useSdkNotifyOff = initiatedBy === 'customer' || skipEmail === true;
      const digioKyc = await digioService.createKycRequest(
        {
          customer_identifier: digioIdentifier,
          customer_name: fullName.slice(0, 100),
          customer_email: customerEmail || undefined,
          customer_phone: mobile10 || undefined,
          redirect_url: returnUrl,
          notify_customer: useSdkNotifyOff ? false : true,
        },
        uid
      );

      const requestId = digioKyc.id || digioKyc.kid || digioKyc.request_id;
      const identifier = String(
        digioKyc.customer_identifier || mobile10 || customerEmail || ''
      ).trim();
      const tokenId =
        digioKyc.access_token?.id ||
        (typeof digioKyc.access_token === 'string' ? digioKyc.access_token : null) ||
        digioKyc.tokenId ||
        null;
      const accessUrl =
        digioKyc.accessUrl ||
        digioKyc.kycUrl ||
        digioService.resolveKycAccessUrl(digioKyc, { preferredIdentifier: identifier }) ||
        null;
      if (!requestId || (!tokenId && !accessUrl)) {
        throw new Error('Digio KYC did not return a request id with access token or customer URL');
      }

      const kycData = {
        kyc_type: KYC_TYPE.DIGIO,
        verification_status: 'initiated',
        digio_request_id: String(requestId),
        digilocker_code: String(requestId),
        wf_source: wfSource,
        wf_status: 'IN_PROGRESS',
        verification_response: JSON.stringify({
          provider: 'digio_kyc',
          uid,
          requestId: String(requestId),
          identifier,
          tokenId: tokenId ? String(tokenId) : null,
          accessUrl,
          kycUrl: accessUrl,
          generatedAt: initiatedAt,
          initiatedBy,
          actorId,
          initiatedAt,
          digioRaw: digioKyc,
        }),
      };

      if (existingKYC) {
        await updateKYCRecord(existingKYC.id, kycData);
      } else {
        await db.insert(TABLES.EKYC_VERIFICATIONS, { user_id: userId, ...kycData });
      }

      await updateApplicationStep(userId, 'ekyc', STEP_STATUS.IN_PROGRESS, loanApp.id);

      await logVerificationAudit(
        userId,
        applicationId,
        'EKYC',
        String(requestId),
        'DIGIO_KYC_INITIATE',
        'IN_PROGRESS',
        null,
        { initiatedBy, accessUrlPresent: true },
        initiatedBy === 'customer' ? 'USER' : 'ADMIN',
        actorId
      );

      let emailSent = false;
      let emailSkippedReason = null;
      if (skipEmail) {
        emailSkippedReason = 'skipped_customer_initiate';
      } else if (customerEmail) {
        const mailResult = await sendDigiLockerLinkEmail(
          customerEmail,
          fullName,
          loanRef || loanApp.application_number || applicationId,
          accessUrl
        );
        emailSent = !!(mailResult && mailResult.success && !mailResult.skipped);
        if (!emailSent) {
          emailSkippedReason = mailResult?.reason || mailResult?.error || 'send_failed';
          console.warn(
            `[DigioKYC] Link email not delivered to ${customerEmail}: ${emailSkippedReason}`
          );
        }
      } else {
        emailSkippedReason = 'no_customer_email';
        console.warn(`[DigioKYC] No customer email for app ${applicationId} — share link manually`);
      }

      return {
        alreadyVerified: false,
        requestId: String(requestId),
        identifier,
        tokenId: tokenId ? String(tokenId) : null,
        accessUrl,
        kycUrl: accessUrl,
        emailSent,
        emailTo: customerEmail || null,
        emailSkippedReason,
        verificationStatus: 'initiated',
        initiatedBy,
        message: emailSent
          ? 'Digio KYC started. Link emailed to the customer for Aadhaar + PAN consent.'
          : skipEmail
            ? 'Digio KYC started. Complete Aadhaar + PAN via Digio.'
            : 'Digio KYC started. Share/open the link so the customer can complete Aadhaar + PAN consent.',
        pennyDrop: null,
      };
    }

    // Fresh Digitap URL on each explicit Start (sessions expire; matches admin re-run behavior)
    const nameParts = fullName.split(/\s+/).filter(Boolean);
    const firstName = nameParts[0] || 'Customer';
    const lastName = nameParts.length > 1 ? nameParts.slice(1).join(' ') : firstName;

    const generatePayload = {
      uid,
      firstName: firstName.slice(0, 45),
      lastName: String(lastName).slice(0, 45),
      mobile: mobile10,
      emailId: customerEmail || user.email,
    };
    if (redirectionUrl) {
      generatePayload.redirectionUrl = redirectionUrl;
    }

    const digilocker = await digitapDigilockerService.generateUrl(generatePayload);

    const accessUrl = digilocker.url || digilocker.kycUrl;
    if (!accessUrl) {
      throw new Error('Digitap DigiLocker did not return a customer URL');
    }

    const kycData = {
      kyc_type: KYC_TYPE.DIGITAP,
      verification_status: 'initiated',
      digio_request_id: digilocker.transactionId,
      digilocker_code: digilocker.transactionId,
      wf_source: wfSource,
      wf_status: 'IN_PROGRESS',
      verification_response: JSON.stringify({
        provider: 'digitap_digilocker',
        uid,
        transactionId: digilocker.transactionId,
        accessUrl,
        kycUrl: digilocker.kycUrl,
        generatedAt: initiatedAt,
        initiatedBy,
        actorId,
        initiatedAt,
      }),
    };

    if (existingKYC) {
      await updateKYCRecord(existingKYC.id, kycData);
    } else {
      await db.insert(TABLES.EKYC_VERIFICATIONS, { user_id: userId, ...kycData });
    }

    await updateApplicationStep(userId, 'ekyc', STEP_STATUS.IN_PROGRESS, loanApp.id);

    await logVerificationAudit(
      userId,
      applicationId,
      'EKYC',
      digilocker.transactionId,
      'DIGITAP_DIGILOCKER_INITIATE',
      'IN_PROGRESS',
      null,
      { initiatedBy, accessUrlPresent: true },
      initiatedBy === 'customer' ? 'USER' : 'ADMIN',
      actorId
    );

    let emailSent = false;
    let emailSkippedReason = null;
    if (skipEmail) {
      emailSkippedReason = 'skipped_customer_initiate';
    } else if (customerEmail) {
      const mailResult = await sendDigiLockerLinkEmail(
        customerEmail,
        fullName,
        loanRef || loanApp.application_number || applicationId,
        accessUrl
      );
      emailSent = !!(mailResult && mailResult.success && !mailResult.skipped);
      if (!emailSent) {
        emailSkippedReason = mailResult?.reason || mailResult?.error || 'send_failed';
        console.warn(
          `[DigiLocker] Link email not delivered to ${customerEmail}: ${emailSkippedReason}`
        );
      }
    } else {
      emailSkippedReason = 'no_customer_email';
      console.warn(`[DigiLocker] No customer email for app ${applicationId} — share link manually`);
    }

    return {
      alreadyVerified: false,
      requestId: digilocker.transactionId,
      accessUrl,
      kycUrl: digilocker.kycUrl || null,
      emailSent,
      emailTo: customerEmail || null,
      emailSkippedReason,
      verificationStatus: 'initiated',
      initiatedBy,
      message: emailSent
        ? 'Digitap DigiLocker started. Link emailed to the customer for Aadhaar + PAN consent.'
        : skipEmail
          ? 'Digitap DigiLocker started. Open the link to complete Aadhaar + PAN consent.'
          : 'Digitap DigiLocker started. Share/open the link so the customer can complete Aadhaar + PAN consent.',
      pennyDrop: null,
    };
  }

  /**
   * Standalone PAN Verification
   * @param {Integer} userId - User ID
   * @param {Object} panData - { id_no, aadhaar, name?, remark?, adminId? }
   */
  async verifyPan(userId, panData) {
    // 🛡️ READ-ONLY WORKFLOW GUARD (Check if any active application is terminal)
    const activeApp = await db.select('tbl_loan_applications', 'application_status', 'user_id = ? ORDER BY id DESC LIMIT 1', [userId]);
    if (activeApp && ['rejected', 'offer_rejected', 'closed'].includes(activeApp.application_status)) {
       throw new Error(`This application is in a terminal state (${activeApp.application_status.replace(/_/g, ' ')}) and cannot be modified.`);
    }

    try {
      // 1.5 Fetch existing PAN verification to check retries
      let existingRecord = await db.select('tbl_pan_verifications', '*', 'user_id = ? ORDER BY id DESC LIMIT 1', [userId]);
      let currentRetryCount = Number(existingRecord?.wf_retry_count) || 0;
      let maxRetry = Number(existingRecord?.wf_max_retry) || 3;

      if (existingRecord && existingRecord.wf_status === 'BLOCKED') {
         throw new Error('Maximum PAN verification retries exceeded. Please contact support.');
      }

      const panNumber = String(panData.id_no || panData.pan || '').trim().toUpperCase();
      const result = await digitapPanAadhaarLinkService.verifyPanAadhaarLink({
        pan: panNumber,
        aadhaar: panData.aadhaar,
      });

      const isSuccess = result.linked;
      const isPending = result.inProgress;
      if (!isSuccess && !isPending) {
         currentRetryCount += 1;
      }
      const newWfStatus = isSuccess
        ? 'VERIFIED'
        : isPending
          ? 'IN_PROGRESS'
          : currentRetryCount >= maxRetry
            ? 'BLOCKED'
            : 'RETRY_ALLOWED';
      const wfReasonCode = isSuccess ? null : result.linkCode || 'PAN_AADHAAR_LINK_FAILED';
      const wfCustomerMessage = isSuccess ? null : result.message;
      const verificationResponse = {
        provider: 'digitap_pan_aadhaar_link',
        linked: isSuccess,
        inProgress: isPending,
        linkCode: result.linkCode,
        resultCode: result.resultCode,
        requestId: result.requestId,
        clientRefNum: result.clientRefNum,
        message: result.message,
      };

      const logData = {
        user_id: userId,
        pan_number: panNumber,
        full_name: panData.name || existingRecord?.full_name || null,
        dob: existingRecord?.dob || null,
        category: null,
        status: isSuccess ? 'valid' : isPending ? 'pending' : 'invalid',
        name_match: null,
        dob_match: null,
        aadhaar_seeding: 'na',
        remarks: result.message || null,
        verification_response: JSON.stringify(verificationResponse),
        wf_status: newWfStatus,
        wf_reason_code: wfReasonCode,
        wf_customer_message: wfCustomerMessage,
        wf_retry_count: currentRetryCount,
        wf_max_retry: maxRetry,
        wf_editable_fields: JSON.stringify(['panNumber', 'aadhaarNumber']),
        wf_source: 'DIGITAP_PAN_AADHAAR_LINK',
      };

      if (isSuccess) logData.wf_verified_at = getDbTimestamp();
      else if (!isPending) logData.wf_failed_at = getDbTimestamp();

      let recordId;
      if (existingRecord) {
         await db.update('tbl_pan_verifications', logData, 'id = ?', [existingRecord.id]);
         recordId = existingRecord.id;
      } else {
         const insertRes = await db.insert('tbl_pan_verifications', logData);
         recordId = insertRes.insertId;
      }

      await logVerificationAudit(
        userId,
        null,
        'PAN',
        recordId,
        isSuccess ? 'API_VERIFIED' : isPending ? 'API_PENDING' : 'API_FAILED',
        newWfStatus,
        wfReasonCode,
        {
          ...verificationResponse,
          staffRemark: panData.remark ? String(panData.remark).trim() : null,
          adminId: panData.adminId || null,
        }
      );

      if (isSuccess) {
        await db.update(
          TABLES.USER_PROFILES,
          { pancard: panNumber, pancard_verified: 1 },
          'user_id = ?',
          [userId]
        );
      } else {
        const profile = await db.select(TABLES.USER_PROFILES, 'pancard', 'user_id = ?', [userId]);
        if (String(profile?.pancard || '').toUpperCase() === panNumber) {
          await db.update(TABLES.USER_PROFILES, { pancard_verified: 0 }, 'user_id = ?', [userId]);
        }
      }

      return {
        success: isSuccess,
        inProgress: isPending,
        data: verificationResponse,
        panAadhaarLink: verificationResponse,
        wf_status: newWfStatus,
        wf_customer_message: wfCustomerMessage,
        wf_retry_count: currentRetryCount,
        wf_max_retry: maxRetry,
        message: isSuccess
          ? 'PAN and Aadhaar linked successfully; PAN verified.'
          : wfCustomerMessage,
      };
    } catch (error) {
      console.error('KYCService Error (verifyPan):', error.message);
      throw error;
    }
  }

  /**
   * Staff: verify the PAN-Aadhaar link before marking PAN verified.
   */
  async markPanVerifiedManual(userId, { pan, aadhaar, name, remark, adminId } = {}) {
    const panNumber = String(pan || '').trim().toUpperCase();
    if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(panNumber)) {
      throw new Error('Invalid PAN format. Expected e.g. ABCDE1234F');
    }
    if (!remark || String(remark).trim().length < 10) {
      throw new Error('A remark of at least 10 characters is required for manual PAN verification');
    }

    const activeApp = await db.select(
      'tbl_loan_applications',
      'id, application_status',
      'user_id = ? ORDER BY id DESC LIMIT 1',
      [userId]
    );
    if (activeApp && ['rejected', 'offer_rejected', 'closed'].includes(activeApp.application_status)) {
      throw new Error(
        `This application is in a terminal state (${activeApp.application_status.replace(/_/g, ' ')}) and cannot be modified.`
      );
    }

    const ekyc = await db.select(
      TABLES.EKYC_VERIFICATIONS,
      'id, verification_status, aadhaar_name, aadhaar_dob',
      'user_id = ? ORDER BY id DESC LIMIT 1',
      [userId]
    );
    if (!ekyc || String(ekyc.verification_status || '').toLowerCase() !== 'verified') {
      throw new Error('Complete DigiLocker Aadhaar verification before checking the PAN-Aadhaar link');
    }

    const profile = await db.select(TABLES.USER_PROFILES, 'full_name, dob, pancard', 'user_id = ?', [
      userId,
    ]);
    const displayName =
      String(name || ekyc.aadhaar_name || profile?.full_name || '').trim() || 'Customer';
    const result = await this.verifyPan(userId, {
      id_no: panNumber,
      aadhaar,
      name: displayName,
      remark: String(remark).trim(),
      adminId,
    });
    if (result.success) {
      result.message = 'PAN-Aadhaar link verified; PAN marked as verified.';
    }
    return result;
  }

  /**
   * Apply DigiLocker success: ekyc verified + auto PAN + download docs to S3.
   */
  async _completeDigitapDigilockerSuccess(model, kycRecord, transactionId) {
    const axios = require('axios');
    const name = model.name || null;
    const aadhaarMasked = model.maskedAdharNumber || model.maskedAadhaarNumber || null;
    const dobRaw = model.dob || null;
    const genderRaw = model.gender || null;

    let photoUrl = null;
    if (model.image) {
      try {
        const uploadResult = await s3Service.uploadBase64Image(
          model.image,
          kycRecord.user_id,
          'ekyc-photos',
          `aadhaar_${kycRecord.user_id}_${Date.now()}.jpg`
        );
        photoUrl = uploadResult.url;
      } catch (uploadError) {
        console.error('[Digitap DigiLocker] Aadhaar photo S3 upload failed:', uploadError.message);
      }
    }

    const files = Array.isArray(model.digilockerFiles) ? model.digilockerFiles : [];
    const storedDocs = [];
    let extractedPan = null;

    for (const file of files) {
      const docLink = file?.docLink;
      const docType = String(file?.docType || 'DOC').toUpperCase();
      const ext = String(file?.docExtension || 'bin').toLowerCase().replace(/^\./, '');
      if (!docLink) continue;
      try {
        const resp = await axios.get(docLink, {
          responseType: 'arraybuffer',
          timeout: 45000,
          maxContentLength: 15 * 1024 * 1024,
        });
        const buffer = Buffer.from(resp.data);
        const originalName = `${docType.toLowerCase()}_${transactionId}.${ext || 'bin'}`;
        const contentType =
          ext === 'pdf'
            ? 'application/pdf'
            : ext === 'xml'
              ? 'application/xml'
              : ext === 'jpg' || ext === 'jpeg'
                ? 'image/jpeg'
                : 'application/octet-stream';
        const uploaded = await s3Service.uploadBuffer(buffer, {
          userId: kycRecord.user_id,
          category: 'digilocker-docs',
          originalName,
          contentType,
          acl: 'private',
        });
        storedDocs.push({
          docType,
          docExtension: ext,
          s3Url: uploaded.url,
          s3Key: uploaded.key,
        });

        if ((docType.includes('PAN') || docType === 'PANCR') && (ext === 'xml' || ext === 'txt')) {
          const text = buffer.toString('utf8');
          const panMatch = text.match(/\b([A-Z]{5}[0-9]{4}[A-Z])\b/i);
          if (panMatch) extractedPan = panMatch[1].toUpperCase();
        }
      } catch (docErr) {
        console.error(
          `[Digitap DigiLocker] Failed to store ${docType} for txn ${transactionId}:`,
          docErr.message
        );
      }
    }

    const topLevelPan =
      model.pan ||
      model.panNumber ||
      model.pan_number ||
      (typeof model.pancard === 'string' ? model.pancard : null);
    if (topLevelPan && /^[A-Z]{5}[0-9]{4}[A-Z]$/i.test(String(topLevelPan))) {
      extractedPan = String(topLevelPan).toUpperCase();
    }

    const dobFormatted = dobRaw
      ? moment(dobRaw, ['DD-MM-YYYY', 'DD/MM/YYYY'], true).isValid()
        ? moment(dobRaw, ['DD-MM-YYYY', 'DD/MM/YYYY']).format('YYYY-MM-DD')
        : null
      : null;
    const g = String(genderRaw || '').toLowerCase();
    const genderNorm = g === 'm' || g === 'male' ? 'male' : g === 'f' || g === 'female' ? 'female' : g || null;

    await updateKYCRecord(kycRecord.id, {
      kyc_type: KYC_TYPE.DIGITAP,
      verification_status: VERIFICATION_STATUS.VERIFIED,
      verified_at: getDbTimestamp(),
      aadhaar_number_masked: aadhaarMasked,
      aadhaar_name: name,
      aadhaar_photo_url: photoUrl,
      aadhaar_dob: dobFormatted,
      aadhaar_gender: genderNorm,
      aadhaar_address: JSON.stringify(model.address || {}),
      digio_request_id: transactionId,
      digilocker_code: transactionId,
      verification_response: JSON.stringify({
        provider: 'digitap_digilocker',
        transactionId,
        model: {
          ...model,
          image: model.image ? '[REDACTED_BASE64]' : undefined,
          xmlResponse: model.xmlResponse ? '[REDACTED_XML]' : undefined,
        },
        storedDocs,
        completedAt: new Date().toISOString(),
      }),
    });

    const userUpdate = {
      full_name: name || undefined,
      dob: dobFormatted || undefined,
      gender: genderNorm || undefined,
    };
    const normalizedAddress = normalizeAadhaarAddress(model.address);
    if (normalizedAddress) {
      userUpdate.current_address = normalizedAddress.street || normalizedAddress.fullAddress;
      userUpdate.address = normalizedAddress.fullAddress;
      userUpdate.city = normalizedAddress.city;
      userUpdate.state = normalizedAddress.state;
      userUpdate.pincode = normalizedAddress.pincode;
    }
    if (extractedPan) {
      userUpdate.pancard = extractedPan;
      userUpdate.pancard_verified = 0;
    }
    const finalUpdate = Object.fromEntries(
      Object.entries(userUpdate).filter(([, v]) => v !== undefined)
    );
    if (Object.keys(finalUpdate).length) {
      await db.update(TABLES.USER_PROFILES, finalUpdate, 'user_id = ?', [kycRecord.user_id]);
    }

    if (extractedPan) {
      const panLog = {
        user_id: kycRecord.user_id,
        pan_number: extractedPan,
        full_name: name || null,
        dob: dobFormatted,
        status: 'pending',
        name_match: null,
        dob_match: null,
        aadhaar_seeding: 'na',
        remarks: 'Verify PAN-Aadhaar linkage before marking PAN verified.',
        verification_response: JSON.stringify({
          provider: 'digitap_digilocker',
          transactionId,
          source: 'DIGILOCKER_PANCR',
          panAadhaarLink: { status: 'not_checked' },
        }),
        wf_source: 'DIGITAP_DIGILOCKER',
        wf_status: 'ACTION_REQUIRED',
        wf_reason_code: 'PAN_AADHAAR_LINK_CHECK_REQUIRED',
        wf_customer_message: 'Verify PAN-Aadhaar linkage before marking PAN verified.',
        wf_retry_count: 0,
        wf_max_retry: 3,
        wf_editable_fields: JSON.stringify(['panNumber', 'aadhaarNumber']),
      };
      const existingPan = await db.select(
        TABLES.PAN_VERIFICATIONS,
        'id',
        'user_id = ? ORDER BY id DESC LIMIT 1',
        [kycRecord.user_id]
      );
      if (existingPan) {
        await db.update(TABLES.PAN_VERIFICATIONS, panLog, 'id = ?', [existingPan.id]);
      } else {
        await db.insert(TABLES.PAN_VERIFICATIONS, panLog);
      }
    }

    const aadhaarDigits = String(aadhaarMasked || '').replace(/\D/g, '');
    if (aadhaarDigits.length === 12) {
      await bindAadhaarHash(kycRecord.user_id, aadhaarDigits).catch((e) => {
        console.error('[AadhaarHash] DigiLocker bind failed:', e.message);
        if (e.code === 'AADHAAR_CUSTOMER_EXISTS') throw e;
      });
    }

    // DigiLocker verified — keep journey step in progress until customer uploads Aadhaar/PAN photos
    await updateApplicationStep(kycRecord.user_id, 'ekyc', STEP_STATUS.IN_PROGRESS);
    try {
      await this.runAutomaticSelfieChecks(kycRecord.user_id);
    } catch (autoErr) {
      console.error('[KYC] Automatic selfie checks after DigiLocker failed:', autoErr.message);
    }

    try {
      const fraudDetectionService = require('../../../services/fraud/fraudDetectionService');
      await fraudDetectionService.evaluate({
        userId: kycRecord.user_id,
        loanApplicationId: kycRecord.loan_application_id || null,
        stage: 'kyc',
        context: {
          profile: { pancard: extractedPan || null },
        },
      });
    } catch (fraudErr) {
      console.warn('[Digitap DigiLocker] Fraud evaluate skipped:', fraudErr.message);
    }

    return {
      status: 'verified',
      userId: kycRecord.user_id,
      panVerified: false,
      panReceived: !!extractedPan,
      panLinkCheckRequired: !!extractedPan,
      docsStored: storedDocs.length,
    };
  }

  /**
   * Digitap DigiLocker webhook (Success / failure).
   */
  async handleDigitapDigilockerWebhook(payload) {
    const transactionId = String(
      payload?.transactionId || payload?.txnId || payload?.transaction_id || ''
    ).trim();
    const statusRaw = String(payload?.status || '').toLowerCase();
    const isSuccess = statusRaw === 'success' || statusRaw === 's';

    console.log(
      `[Digitap DigiLocker Webhook] txn=${transactionId || 'n/a'} status=${statusRaw || 'n/a'}`
    );

    if (!transactionId) {
      return { status: 'ignored', reason: 'missing_transactionId' };
    }

    const kycRecord = await db.select(
      TABLES.EKYC_VERIFICATIONS,
      '*',
      'digilocker_code = ? OR digio_request_id = ?',
      [transactionId, transactionId]
    );

    if (!kycRecord) {
      console.log(`[Digitap DigiLocker Webhook] No KYC row for txn ${transactionId}`);
      return { status: 'not_found' };
    }

    if (!isSuccess) {
      await updateKYCRecord(kycRecord.id, {
        verification_status: VERIFICATION_STATUS.FAILED,
        verification_response: JSON.stringify({
          provider: 'digitap_digilocker',
          transactionId,
          failure: {
            code: payload?.code,
            msg: payload?.msg,
            errorCode: payload?.errorCode,
          },
          at: new Date().toISOString(),
        }),
      });
      return { status: 'failed', userId: kycRecord.user_id };
    }

    try {
      let model = payload?.data || null;
      if (!model || String(model.status || '').toLowerCase() !== 's') {
        const details = await digitapDigilockerService.getDetails(transactionId);
        if (details.errorCode || (details.code && String(details.code) !== '200')) {
          throw new Error(details.msg || 'get-digilocker-details failed');
        }
        model = details.model;
      }
      if (!model || (model.status && String(model.status).toLowerCase() !== 's')) {
        throw new Error('DigiLocker details not successful yet');
      }
      return await this._completeDigitapDigilockerSuccess(model, kycRecord, transactionId);
    } catch (error) {
      console.error('[Digitap DigiLocker Webhook] Processing error:', error.message);
      await updateKYCRecord(kycRecord.id, {
        verification_status: VERIFICATION_STATUS.FAILED,
        verification_response: JSON.stringify({
          provider: 'digitap_digilocker',
          transactionId,
          error: error.message,
          errorCode: error.code || error.digitap?.errorCode,
          at: new Date().toISOString(),
        }),
      });
      throw error;
    }
  }

  /**
   * Handle DigiO Webhook
   * @param {Object} payload - DigiO Webhook Payload
   * @param {string} signature - x-digio-signature header
   * @param {Buffer} rawBody - Raw request body buffer for HMAC
   */
  async handleDigioWebhook(payload, signature, rawBody = null, requestId = null, options = {}) {
    const { event, reference_id } = payload;
    const eventName = event?.toLowerCase() || '';
    const skipSignature = options.skipSignature === true;

    console.log(`[DigiO Webhook] Processing event: ${eventName}`);

    // 0. Verify Signature if secret is configured (skip for internal Digio status poll)
    if (config.digioWebhookSecret && !skipSignature) {
      if (!signature) {
        throw new Error('Missing x-digio-signature or x-digio-checksum header');
      }

      const hmac = crypto.createHmac('sha256', config.digioWebhookSecret);
      
      // Use rawBody if available, otherwise fallback to JSON.stringify (less reliable)
      if (rawBody) {
        hmac.update(rawBody);
      } else {
        hmac.update(JSON.stringify(payload));
      }
      
      const expectedSignature = hmac.digest('hex');

      if (signature !== expectedSignature) {
        console.error(`[DigiO Webhook] Invalid signature. Expected: ${expectedSignature}, Received: ${signature}`);
        throw new Error('Invalid webhook signature');
      }
      console.log('[DigiO Webhook] Signature verified successfully');
    }

    // documents.pulled.successfully arrives before kyc.request.completed — treat as completion signal too.
    const completionEvents = new Set([
      'kyc.completed',
      'kyc.request.completed',
      'kyc_request_completed',
      'kyc_completed',
      'documents.pulled.successfully',
    ]);
    if (!completionEvents.has(eventName)) {
      console.log(`Ignoring DigiO event: ${event}`);
      return { status: 'ignored' };
    }

    // DigiLocker pull payload uses kyc_request_id; identity KYC uses kyc_request.id
    let digioRequestId = requestId ? String(requestId) : null;
    if (!digioRequestId) {
      digioRequestId =
        payload?.payload?.digilocker_request?.kyc_request_id ||
        payload?.payload?.kyc_request?.id ||
        payload?.payload?.digilocker_request?.id ||
        null;
      if (digioRequestId) digioRequestId = String(digioRequestId);
    }

    // 1. Find KYC record (Identity Verification) using the extracted entity ID (KID_...)
    const kycRecord = await db.select(TABLES.EKYC_VERIFICATIONS, '*', 'digilocker_code = ?', [digioRequestId]);
    
    // 2. Find Bank Detail record (Penny Drop)
    const bankRecord = await db.select('tbl_disbursal_bank_details', '*', 'penny_drop_ref = ?', [digioRequestId]);

    if (!kycRecord && !bankRecord) {
      console.log(`[DigiO Webhook] No record found for request ${digioRequestId}. Note: We use digilocker_code/penny_drop_ref to store DigiO IDs.`);
      return { status: 'not_found' };
    }

    try {
      // 3. Fetch detailed results from DigiO
      const details = await digioService.getKycStatus(digioRequestId);
      console.log(`[DigiO Webhook] DigiO Status Response:`, JSON.stringify(details, null, 2));

      const isSuccess = ['completed', 'approval_pending', 'approved'].includes(details.status) ||
        ['completed', 'approval_pending', 'approved'].includes(details.state);

      if (!isSuccess) {
        console.log(`[DigiO Webhook] KYC not successful yet. Current status: ${details.status || details.state}`);
        return { status: 'pending_digio', current_status: details.status || details.state };
      }

      // ==========================================
      // CASE A: PENNY DROP (Bank Verification)
      // ==========================================
      if (bankRecord) {
        console.log(`[DigiO Webhook] Ignoring Penny Drop for Application Reference: ${reference_id}. V4 is Synchronous.`);
        return { status: 'ignored (V4 Synchronous)', recordType: 'bank_details' };
      }

      // ==========================================
      // CASE B: IDENTITY KYC (Aadhaar/PAN)
      // ==========================================
      console.log(`[DigiO Webhook] Processing Identity KYC for Request: ${digioRequestId}`);

      // Extract Aadhaar/PAN/Identifiers from evidence
      const actions = details.actions || [];
      const kycAction = actions.find(a => a.type === 'KYC' || a.action_type === 'KYC' || (a.details && (a.details.aadhaar || a.details.pan)));

      if (!kycAction) {
        console.log(`[DigiO Webhook] No KYC action details found in response yet.`);
        return { status: 'no_details_yet' };
      }

      const kycDetails = kycAction.details || {};

      const aadhaarData = kycDetails.aadhaar || {};
      const panData = kycDetails.pan || kycDetails.id_card || {}; // Detect PAN

      const name = aadhaarData.name || panData.name || details.customer_name;

      // Aadhaar number extraction (handling masked vs raw)
      const aadhaarRaw = aadhaarData.uid || aadhaarData.id_number || '';
      const aadhaarMasked = aadhaarRaw.includes('x') ? aadhaarRaw : maskAadhaar(aadhaarRaw);

      // 3. Handle Aadhaar Image (Base64 → S3)
      let photoUrl = null;
      if (aadhaarData.image) {
        try {
          console.log(`[DigiO Webhook] Uploading Aadhaar photo to S3...`);
          const uploadResult = await s3Service.uploadBase64Image(
            aadhaarData.image,
            kycRecord.user_id,
            'ekyc-photos',
            `aadhaar_${kycRecord.user_id}_${Date.now()}.jpg`
          );
          photoUrl = uploadResult.url;
        } catch (uploadError) {
          console.error(`[DigiO Webhook] S3 upload failed:`, uploadError);
        }
      }

      // 4. Update KYC record (Directly to VERIFIED)
      await updateKYCRecord(kycRecord.id, {
        verification_status: VERIFICATION_STATUS.VERIFIED,
        verified_at: getDbTimestamp(),
        aadhaar_number_masked: aadhaarMasked,
        aadhaar_name: name,
        aadhaar_photo_url: photoUrl,
        aadhaar_dob: aadhaarData.dob ? moment(aadhaarData.dob, 'DD/MM/YYYY').format('YYYY-MM-DD') : 
                     (aadhaarData.dob ? moment(aadhaarData.dob, 'DD-MM-YYYY').format('YYYY-MM-DD') : null),
        aadhaar_gender: aadhaarData.gender ? (aadhaarData.gender.toLowerCase() === 'm' ? 'male' : (aadhaarData.gender.toLowerCase() === 'f' ? 'female' : aadhaarData.gender.toLowerCase())) : null,
        aadhaar_address: JSON.stringify(aadhaarData.current_address_details || aadhaarData.address || {}),
        verification_response: JSON.stringify(details)
      });

      // 5. Update user profile
      const userUpdate = {
        full_name: name,
        dob: aadhaarData.dob ? moment(aadhaarData.dob, 'DD/MM/YYYY').isValid() ? moment(aadhaarData.dob, 'DD/MM/YYYY').format('YYYY-MM-DD') : moment(aadhaarData.dob, 'DD-MM-YYYY').format('YYYY-MM-DD') : undefined,
        gender: aadhaarData.gender ? (aadhaarData.gender.toLowerCase() === 'm' ? 'male' : (aadhaarData.gender.toLowerCase() === 'f' ? 'female' : aadhaarData.gender.toLowerCase())) : undefined,
      };

      // Extract and normalize address from DigiO response.
      const normalizedAddress = normalizeAadhaarAddress(
        aadhaarData.current_address_details || aadhaarData.address || aadhaarData.current_address
      );
      if (normalizedAddress) {
        userUpdate.current_address = normalizedAddress.street || normalizedAddress.fullAddress;
        userUpdate.address = normalizedAddress.fullAddress;
        userUpdate.city = normalizedAddress.city;
        userUpdate.state = normalizedAddress.state;
        userUpdate.pincode = normalizedAddress.pincode;
      }

      // If PAN is found, update profile
      const panNumber = panData.number || panData.id_number;
      if (panNumber && (panData.type === 'PAN' || panData.id_type === 'PAN' || /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/.test(panNumber))) {
        userUpdate.pancard = panNumber;
        userUpdate.pancard_verified = 1;
      }

      // Filter out undefined
      const finalUpdate = Object.fromEntries(Object.entries(userUpdate).filter(([_, v]) => v !== undefined));

      await db.update(TABLES.USER_PROFILES, finalUpdate, 'user_id = ?', [kycRecord.user_id]);

      const aadhaarDigits = String(aadhaarRaw || '').replace(/\D/g, '');
      if (aadhaarDigits.length === 12) {
        await bindAadhaarHash(kycRecord.user_id, aadhaarDigits).catch((e) => {
          console.error('[AadhaarHash] bind failed:', e.message);
          if (e.code === 'AADHAAR_CUSTOMER_EXISTS') throw e;
        });
      }

      // DigiLocker verified — docs upload still required before journey step completes
      await updateApplicationStep(kycRecord.user_id, 'ekyc', STEP_STATUS.IN_PROGRESS);

      console.log(`[DigiO Webhook] KYC request ${digioRequestId} verified successfully.`);
      return { status: 'verified', userId: kycRecord.user_id };

    } catch (error) {
      console.error('DigiO Webhook Processing Error:', error);
      if (kycRecord) {
        await updateKYCRecord(kycRecord.id, {
          verification_status: VERIFICATION_STATUS.FAILED,
          verification_response: JSON.stringify({ error: error.message, payload })
        });
      }
      throw error;
    }
  }

  /**
   * Initiate DigiLocker KYC
   */
  async initiateDigiLockerKYC(userId) {
    await checkEligibilityCompleted(userId);
    await checkKYCNotVerified(userId);

    // Generate state token for callback verification
    const stateToken = generateUUID();

    // Create KYC record
    await db.insert(TABLES.EKYC_VERIFICATIONS, {
      user_id: userId,
      kyc_type: KYC_TYPE.DIGILOCKER,
      verification_status: VERIFICATION_STATUS.PENDING,
      digilocker_code: stateToken
    });

    // Get DigiLocker authorization URL
    const authUrl = digiLockerService.getAuthorizationUrl(stateToken);

    return {
      authorizationUrl: authUrl,
      stateToken,
      message: 'Redirect user to the authorization URL'
    };
  }

  /**
   * Handle DigiLocker Callback
   */
  async digiLockerCallback(code, state) {
    if (!code || !state) {
      throw new Error('Invalid callback parameters');
    }

    // Find KYC record by state token
    const kycRecord = await db.select(
      TABLES.EKYC_VERIFICATIONS,
      '*',
      'digilocker_code = ? AND verification_status = ?',
      [state, VERIFICATION_STATUS.PENDING]
    );

    if (!kycRecord) {
      throw new Error('Invalid or expired session');
    }

    try {
      // Exchange code for access token
      const tokenResult = await digiLockerService.getAccessToken(code);

      if (!tokenResult.success) {
        await updateKYCRecord(kycRecord.id, {
          verification_status: VERIFICATION_STATUS.FAILED,
          verification_response: JSON.stringify({ error: tokenResult.message })
        });
        throw new Error('Failed to get access token');
      }

      const accessToken = tokenResult.data.access_token;

      // Fetch Aadhaar details
      const aadhaarResult = await digiLockerService.getAadhaarDetails(accessToken);

      if (!aadhaarResult.success) {
        await updateKYCRecord(kycRecord.id, {
          verification_status: VERIFICATION_STATUS.FAILED,
          verification_response: JSON.stringify({ error: aadhaarResult.message })
        });
        throw new Error('Failed to fetch Aadhaar details');
      }

      const aadhaarData = aadhaarResult.data;

      // Update KYC record with Aadhaar details
      await updateKYCRecord(kycRecord.id, {
        digilocker_token: accessToken,
        aadhaar_number_masked: maskAadhaar(aadhaarData.uid || ''),
        aadhaar_name: aadhaarData.name || '',
        aadhaar_dob: aadhaarData.dob || null,
        aadhaar_gender: aadhaarData.gender || '',
        aadhaar_address: JSON.stringify(aadhaarData.address || {}),
        aadhaar_photo_url: aadhaarData.photo || null,
        verification_status: VERIFICATION_STATUS.VERIFIED,
        verified_at: getDbTimestamp(),
        verification_response: JSON.stringify(aadhaarData)
      });

      // Update user profile (single source of truth for all document generators)
      const normalizedAddress = normalizeAadhaarAddress(aadhaarData.address || aadhaarData.current_address);
      const userProfileUpdate = {
        full_name: aadhaarData.name || null,
        pancard_verified: 1
      };
      if (normalizedAddress) {
        userProfileUpdate.current_address = normalizedAddress.street || normalizedAddress.fullAddress;
        userProfileUpdate.address = normalizedAddress.fullAddress;
        userProfileUpdate.city = normalizedAddress.city;
        userProfileUpdate.state = normalizedAddress.state;
        userProfileUpdate.pincode = normalizedAddress.pincode;
      }

      await db.update(TABLES.USER_PROFILES, userProfileUpdate, 'user_id = ?', [kycRecord.user_id]);

      // DigiLocker verified — docs upload still required before journey step completes
      await updateApplicationStep(kycRecord.user_id, 'ekyc', STEP_STATUS.IN_PROGRESS);

      return { success: true, nextStep: 'selfie' };

    } catch (error) {
      await updateKYCRecord(kycRecord.id, {
        verification_status: VERIFICATION_STATUS.FAILED,
        verification_response: JSON.stringify({ error: error.message })
      });
      throw error;
    }
  }

  /**
   * Digio DigiKYC poll fallback when webhook is delayed (KID… request ids).
   */
  async syncDigioKycIfReady(userId, kycRecord) {
    if (!userId || !kycRecord || !config.digioKycLiveEnabled || !config.digioConfigured) {
      return { synced: false, status: null };
    }
    const status = String(kycRecord.verification_status || '').toLowerCase();
    if (status === VERIFICATION_STATUS.VERIFIED) {
      return { synced: false, status: 'verified', kyc: kycRecord };
    }
    const requestId = String(
      kycRecord.digio_request_id || kycRecord.digilocker_code || ''
    ).trim();
    if (!/^KID/i.test(requestId)) return { synced: false, status: status || null, kyc: kycRecord };

    const openStatuses = new Set(['initiated', 'pending', 'in_progress', 'manual']);
    if (!openStatuses.has(status)) {
      return { synced: false, status: status || null, kyc: kycRecord };
    }

    try {
      const details = await digioService.getKycStatus(requestId);
      const digioStatus = String(details.status || details.state || '').toLowerCase();
      if (!['completed', 'approval_pending', 'approved'].includes(digioStatus)) {
        return { synced: false, status: status || null, kyc: kycRecord };
      }
      // Reuse webhook completion path with a synthetic completed event payload.
      await this.handleDigioWebhook(
        {
          event: 'kyc.request.completed',
          reference_id: details.reference_id || null,
          payload: { kyc_request: { id: requestId, status: digioStatus } },
        },
        null,
        null,
        requestId,
        { skipSignature: true }
      );
      const refreshed = await db.select(TABLES.EKYC_VERIFICATIONS, '*', 'id = ?', [kycRecord.id]);
      return {
        synced: true,
        status: String(refreshed?.verification_status || 'verified').toLowerCase(),
        kyc: refreshed || kycRecord,
      };
    } catch (err) {
      console.error(`[Digio KYC Sync] user=${userId} kid=${requestId}:`, err.message);
      return { synced: false, status: status || null, kyc: kycRecord };
    }
  }

  /**
   * If DigiLocker session is still open in DB but Digitap already has success details,
   * complete the KYC row (covers missed/late webhooks and customer return polling).
   * @returns {Promise<{ synced: boolean, status: string|null, kyc?: object }>}
   */
  async syncDigitapDigilockerIfReady(userId) {
    if (!userId) return { synced: false, status: null };

    // Deduplication: If a sync is already in flight for this user, return immediately without duplicate HTTP request
    if (inFlightSyncs.has(userId)) {
      return { synced: false, status: null, inFlight: true };
    }

    // Cooldown: If checked within the last 10 seconds, do not hammer external Digitap API again
    const lastCheck = lastSyncTimestamp.get(userId);
    if (lastCheck && Date.now() - lastCheck < DIGILOCKER_SYNC_COOLDOWN_MS) {
      return { synced: false, status: null, throttled: true };
    }

    const kycRecord = await db.select(
      TABLES.EKYC_VERIFICATIONS,
      '*',
      'user_id = ? ORDER BY id DESC LIMIT 1',
      [userId]
    );
    if (!kycRecord) return { synced: false, status: null };

    const status = String(kycRecord.verification_status || '').toLowerCase();
    if (status === VERIFICATION_STATUS.VERIFIED) {
      return { synced: false, status: 'verified', kyc: kycRecord };
    }

    const txnId = String(
      kycRecord.digilocker_code || kycRecord.digio_request_id || ''
    ).trim();
    if (!txnId) return { synced: false, status: status || null, kyc: kycRecord };

    // Digio DigiKYC (KID…) — never call Digitap DigiLocker APIs for these sessions.
    if (/^KID/i.test(txnId) || String(kycRecord.kyc_type || '').toLowerCase() === 'digio') {
      return this.syncDigioKycIfReady(userId, kycRecord);
    }

    const openStatuses = new Set(['initiated', 'pending', 'in_progress', 'manual']);
    const kycType = String(kycRecord.kyc_type || '').toLowerCase();
    const looksDigitap =
      ['digitap', 'digilocker'].includes(kycType) ||
      Boolean(kycRecord.digilocker_code);

    // Allow sync when still open, or when a DigiLocker txn exists but status was clobbered to manual/pending
    if (!openStatuses.has(status) && !(looksDigitap && status !== 'failed' && status !== 'verified')) {
      return { synced: false, status: status || null, kyc: kycRecord };
    }
    if (status === 'failed') {
      return { synced: false, status: 'failed', kyc: kycRecord };
    }
    if (!config.digitapDigilockerLiveEnabled) {
      return { synced: false, status: status || null, kyc: kycRecord };
    }

    inFlightSyncs.add(userId);
    lastSyncTimestamp.set(userId, Date.now());
    if (lastSyncTimestamp.size > 5000) {
      const now = Date.now();
      for (const [k, v] of lastSyncTimestamp.entries()) {
        if (now - v > 60000) lastSyncTimestamp.delete(k);
      }
    }

    try {
      // 8-second timeout guard so external API delays never block customer HTTP requests indefinitely
      const timeoutPromise = new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Digitap sync timed out after 8s')), 8000)
      );
      const details = await Promise.race([
        digitapDigilockerService.getDetails(txnId),
        timeoutPromise
      ]);

      if (details.errorCode || (details.code && String(details.code) !== '200')) {
        return { synced: false, status: status || null, kyc: kycRecord };
      }
      const model = details.model;
      if (!model || (model.status && String(model.status).toLowerCase() !== 's')) {
        return { synced: false, status: status || null, kyc: kycRecord };
      }
      const result = await this._completeDigitapDigilockerSuccess(model, kycRecord, txnId);
      const refreshed = await db.select(
        TABLES.EKYC_VERIFICATIONS,
        '*',
        'id = ?',
        [kycRecord.id]
      );
      return {
        synced: true,
        status: result?.status || 'verified',
        kyc: refreshed || kycRecord,
      };
    } catch (err) {
      console.error(
        `[Digitap DigiLocker Sync] user=${userId} txn=${txnId}:`,
        err.message
      );
      return { synced: false, status: status || null, kyc: kycRecord };
    } finally {
      inFlightSyncs.delete(userId);
    }
  }

  /**
   * Get KYC Status
   */
  async getKYCStatus(userId) {
    await this.syncDigitapDigilockerIfReady(userId);

    const kyc = await db.select(
      TABLES.EKYC_VERIFICATIONS,
      'id, kyc_type, aadhaar_number_masked, aadhaar_name, verification_status, verified_at, created_at, wf_status, wf_source, wf_reason_code, wf_customer_message, wf_retry_count, wf_max_retry, wf_editable_fields, verification_response',
      'user_id = ? ORDER BY id DESC LIMIT 1',
      [userId]
    );

    if (!kyc) {
      return {
        status: 'not_started',
        wf_status: 'NOT_STARTED',
        message: 'Aadhaar identity verification not started'
      };
    }

    let accessUrl = null;
    let initiatedBy = null;
    try {
      const parsed =
        typeof kyc.verification_response === 'string'
          ? JSON.parse(kyc.verification_response || '{}')
          : kyc.verification_response || {};
      accessUrl = parsed?.accessUrl || parsed?.kycUrl || null;
      initiatedBy = parsed?.initiatedBy || null;
    } catch {
      /* ignore */
    }
    if (!initiatedBy && kyc.wf_source) {
      const src = String(kyc.wf_source).toUpperCase();
      if (src === 'CUSTOMER') initiatedBy = 'customer';
      else if (src === 'ADMIN') initiatedBy = 'admin';
    }

    const status = kyc.verification_status;
    return {
      status,
      type: kyc.kyc_type,
      aadhaarMasked: kyc.aadhaar_number_masked,
      name: kyc.aadhaar_name,
      verifiedAt: kyc.verified_at,
      initiatedAt: kyc.created_at,
      wf_status: kyc.wf_status,
      wf_source: kyc.wf_source || null,
      initiatedBy,
      // Only expose DigiLocker URL while session is in progress
      accessUrl:
        status === 'initiated' || status === 'pending' ? accessUrl : null,
      wf_reason_code: kyc.wf_reason_code,
      wf_customer_message: kyc.wf_customer_message,
      wf_retry_count: kyc.wf_retry_count,
      wf_max_retry: kyc.wf_max_retry,
      wf_editable_fields: kyc.wf_editable_fields ? JSON.parse(kyc.wf_editable_fields) : null
    };
  }


  /**
  * Upload Selfie (Updated - No eKYC dependency, includes Geolocation)
  */
  async uploadSelfie(userId, file, geo = { latitude: null, longitude: null }) {
    if (!file) {
      throw new Error('Selfie image is required');
    }

    const applicationIdRaw = geo?.applicationId ?? geo?.application_id ?? null;
    let resolvedAppId = null;
    if (applicationIdRaw != null && String(applicationIdRaw).trim() !== '') {
      try {
        const { resolveApplicationRef } = require('../../../utils/loan/resolveApplicationRef');
        resolvedAppId = await resolveApplicationRef(String(applicationIdRaw).trim());
      } catch {
        resolvedAppId = null;
      }
      if (!resolvedAppId) {
        throw new Error('Application not found');
      }
    }

    // Staff admin sends applicationId for the open case; customers omit it (latest app).
    const appStatusPromise = resolvedAppId
      ? db.select(
          'tbl_loan_applications',
          'id, user_id, application_status',
          'id = ?',
          [resolvedAppId]
        )
      : db.select(
          'tbl_loan_applications',
          'id, user_id, application_status',
          'user_id = ? ORDER BY id DESC LIMIT 1',
          [userId]
        );

    const activeApp = await appStatusPromise;

    // When staff scopes upload to an open case, trust that application's customer.
    // Assisted-mode targetUserId can disagree (wrong userData.id / LAN vs id) — do not block.
    let effectiveUserId = Number(userId);
    if (resolvedAppId && activeApp?.user_id != null) {
      const appUserId = Number(activeApp.user_id);
      if (Number.isFinite(appUserId) && appUserId > 0) {
        if (Number.isFinite(effectiveUserId) && effectiveUserId > 0 && effectiveUserId !== appUserId) {
          console.warn(
            `[KYC] uploadSelfie userId mismatch target=${effectiveUserId} appUser=${appUserId} app=${resolvedAppId}; using application owner`
          );
        }
        effectiveUserId = appUserId;
      }
    }
    if (!Number.isFinite(effectiveUserId) || effectiveUserId <= 0) {
      throw new Error('Could not determine customer for selfie upload');
    }

    if (
      activeApp &&
      ['rejected', 'offer_rejected', 'closed', 'disbursed'].includes(
        String(activeApp.application_status || '').toLowerCase()
      )
    ) {
      throw new Error(
        `This application is in a terminal state (${String(activeApp.application_status).replace(/_/g, ' ')}) and cannot be modified.`
      );
    }

    const existingSelfie = await db.select(
      TABLES.SELFIE_UPLOADS,
      '*',
      'user_id = ? ORDER BY id DESC LIMIT 1',
      [effectiveUserId]
    );

    if (existingSelfie?.cloudinary_public_id) {
      await s3Service.deleteObject(existingSelfie.cloudinary_public_id).catch(console.error);
    }

    const selfieUrl = file.path;
    const publicId = file.filename;

    // Save selfie data
    const selfieData = {
      selfie_url: selfieUrl,
      cloudinary_public_id: publicId,
      verification_status: 'pending', // Can be verified later
      face_match_status: FACE_MATCH_STATUS.PENDING,
      face_match_score: null,
      face_match_response: null,
      liveness_check: 0,
      liveness_response: null,
      wf_status: 'IN_PROGRESS',
      wf_reason_code: null,
      wf_customer_message: null,
      wf_retry_count: 0,
      wf_max_retry: 5,
      wf_editable_fields: JSON.stringify(['selfieImage']),
      wf_source: 'SELFIE_UPLOAD',
      latitude: geo.latitude || null,
      longitude: geo.longitude || null,
      uploaded_at: getDbTimestamp(),
      updated_at: getDbTimestamp()
    };

    if (existingSelfie) {
      await db.update(TABLES.SELFIE_UPLOADS, selfieData, 'id = ?', [existingSelfie.id]);
    } else {
      await db.insert(TABLES.SELFIE_UPLOADS, {
        user_id: effectiveUserId,
        ...selfieData
      });
    }

    // Update application step
    await updateApplicationStep(effectiveUserId, 'selfie', STEP_STATUS.COMPLETED);
    try {
      await this.runAutomaticSelfieChecks(effectiveUserId);
    } catch (autoErr) {
      console.error('[KYC] Automatic selfie checks after upload failed:', autoErr.message);
    }

    let progress = null;
    try {
      const { getProgressForUser } = require('../../loan/services/application/loanService');
      progress = await getProgressForUser(effectiveUserId);
    } catch (err) {
      console.error('[KycService] Progress fetch failed:', err.message);
    }

    return {
      status: 'uploaded',
      selfieUrl,
      latitude: selfieData.latitude,
      longitude: selfieData.longitude,
      message: 'Selfie photo uploaded successfully',
      nextStep: 'bank_statement',
      progress
    };
  }

  /**
   * Get Selfie Status
   */
  async getSelfieStatus(userId) {
    const selfie = await db.select(
      TABLES.SELFIE_UPLOADS,
      'id, selfie_url, face_match_score, face_match_status, liveness_check, created_at, updated_at, wf_status, wf_reason_code, wf_customer_message, wf_retry_count, wf_max_retry, wf_editable_fields',
      'user_id = ? ORDER BY id DESC LIMIT 1',
      [userId]
    );

    if (!selfie) {
      return { status: 'not_uploaded', wf_status: 'NOT_STARTED' };
    }

    const enriched = enrichSelfieRecord({
      ...selfie,
      status: selfie.face_match_status,
      url: selfie.selfie_url,
    });
    return {
      status: enriched.status || selfie.face_match_status,
      selfie_url: enriched.selfie_url,
      url: enriched.url,
      selfie_display_url: enriched.selfie_display_url,
      display_url: enriched.display_url,
      score: selfie.face_match_score,
      livenessCheck: selfie.liveness_check === 1,
      uploadedAt: selfie.created_at,
      wf_status: selfie.wf_status,
      wf_reason_code: selfie.wf_reason_code,
      wf_customer_message: selfie.wf_customer_message,
      wf_retry_count: selfie.wf_retry_count,
      wf_max_retry: selfie.wf_max_retry,
      wf_editable_fields: selfie.wf_editable_fields ? JSON.parse(selfie.wf_editable_fields) : null
    };
  }

  /**
   * Reject Selfie (Admin/Operations)
   * Resets the uploaded selfie and notifies the user to re-upload.
   */
  /**
   * Reject Selfie (Admin/Operations)
   * Resets the uploaded selfie and notifies the user to re-upload.
   */
  async rejectSelfie(applicationId, reason) {
    await this.checkApplicationNotTerminal(applicationId);
    const loanApp = await db.select(TABLES.LOAN_APPLICATIONS, '*', 'id = ?', [applicationId]);
    if (!loanApp) throw new Error('Application not found');

    const userId = loanApp.user_id;

    const selfie = await db.select(TABLES.SELFIE_UPLOADS, '*', 'user_id = ? ORDER BY id DESC LIMIT 1', [userId]);
    if (!selfie) throw new Error('Selfie not found for this user.');

    // A retake wipes the face match score and liveness result, so never allow it
    // once step 4 has passed both checks.
    const alreadyVerified =
      String(selfie.face_match_status || '').toLowerCase() === 'matched' &&
      Number(selfie.liveness_check) === 1;
    if (alreadyVerified) {
      throw new Error(
        'Selfie is already verified (photo matched and liveness passed). A retake link cannot be sent.'
      );
    }

    // Generate secure 32-byte magic token for passwordless retakes
    const crypto = require('crypto');
    const magicToken = crypto.randomBytes(32).toString('hex');
    const magicExpiresAt = moment().add(24, 'hours').format('YYYY-MM-DD HH:mm:ss');

    const retakeUrl = `${process.env.FRONTEND_URL || 'https://loan.lendigomicrocare.com'}/verify-selfie?token=${magicToken}`;

    // Update selfie record to rejected and store magic token (scores reset on re-upload)
    await db.update(TABLES.SELFIE_UPLOADS, {
      verification_status: 'rejected',
      face_match_status: 'pending',
      face_match_score: null,
      face_match_response: JSON.stringify({ reason, admin_reject: true }),
      liveness_check: 0,
      liveness_response: null,
      wf_status: 'RETRY_ALLOWED',
      wf_retry_count: 0,
      wf_max_retry: selfie.wf_max_retry || 5,
      wf_reason_code: 'SELFIE_RETAKE_REQUESTED',
      wf_customer_message: reason || 'Please retake your selfie using the link sent to your email.',
      wf_failed_at: null,
      magic_token: magicToken,
      magic_token_expires_at: magicExpiresAt,
      updated_at: getDbTimestamp()
    }, 'id = ?', [selfie.id]);

    // Mark selfie step failed for this application (STEP_STATUS.REJECTED does not exist)
    await updateApplicationStep(userId, 'selfie', STEP_STATUS.FAILED, loanApp.id);

    // Fetch user info to send notification
    const user = await db.select(TABLES.USER_PROFILES, 'full_name, personal_email', 'user_id = ?', [userId]);
    const account = await db.select(TABLES.USERS, 'email, mobile', 'id = ?', [userId]);
    
    const email = user?.personal_email || account?.email;
    const name = user?.full_name || 'User';

    if (email) {
      const rabbitmqService = require('../../../services/infra/rabbitmqService');
      const notificationService = require('../../../services/notification/notificationService');
      const { MESSAGE_TYPES } = require('../../../config/queues');

      const emailPayload = {
        userEmail: email,
        userName: name,
        applicationNumber: publicLoanRef(loanApp) || digioReferenceId(loanApp, applicationId),
        reason: reason || 'Image is blurry, unclear or does not match official ID.',
        retakeUrl,
      };

      try {
        const queued = rabbitmqService.publishNotification(MESSAGE_TYPES.SELFIE_RETAKE, emailPayload);
        if (!queued) {
          await notificationService.sendSelfieRetakeEmail(
            emailPayload.userEmail,
            emailPayload.userName,
            emailPayload.applicationNumber,
            emailPayload.reason,
            emailPayload.retakeUrl
          );
        }
        console.log(`[KYC/Selfie] Retake email queued for ${email}`);
      } catch (err) {
        console.error('[KYC/Selfie] Failed to send retake notification', err);
      }
    }

    return {
      status: 'rejected',
      retakeUrl: email ? retakeUrl : null,
      message: email
        ? 'Selfie retake link generated and email sent to the customer.'
        : 'Selfie marked for retake (no email on file for this customer).',
    };
  }

  /**
   * Once Aadhaar photo and selfie both exist, run liveness then face match.
   * A failed photo emails one retake link. A second email is not sent while that link is still valid.
   */
  async runAutomaticSelfieChecks(userId) {
    const loanApp = await db.select(
      TABLES.LOAN_APPLICATIONS,
      '*',
      'user_id = ? ORDER BY id DESC LIMIT 1',
      [userId]
    );
    if (!loanApp) return;
    if (['rejected', 'offer_rejected', 'closed', 'settlement_closed'].includes(loanApp.application_status)) {
      return;
    }

    const [selfie, ekyc] = await Promise.all([
      db.select(
        TABLES.SELFIE_UPLOADS,
        'id, selfie_url, face_match_status, liveness_check, wf_status, wf_reason_code, magic_token, magic_token_expires_at',
        'user_id = ? ORDER BY id DESC LIMIT 1',
        [userId]
      ),
      db.select(
        TABLES.EKYC_VERIFICATIONS,
        'id, verification_status, aadhaar_photo_url',
        'user_id = ? ORDER BY id DESC LIMIT 1',
        [userId]
      ),
    ]);

    if (!selfie?.selfie_url || !ekyc?.aadhaar_photo_url) return;
    if (String(ekyc.verification_status || '').toLowerCase() !== 'verified') return;

    const alreadyPassed =
      String(selfie.face_match_status || '').toLowerCase() === 'matched' &&
      Number(selfie.liveness_check) === 1;
    if (alreadyPassed || selfie.wf_status === 'BLOCKED') return;

    const retakeStillOpen =
      selfie.wf_reason_code === 'AUTO_SELFIE_RETAKE' &&
      selfie.magic_token &&
      selfie.magic_token_expires_at &&
      new Date(selfie.magic_token_expires_at) > new Date();
    if (retakeStillOpen) return;

    const isFaceConfigError = (err) =>
      err?.code === 'DIGITAP_FACE_NOT_LIVE' || err?.code === 'DIGITAP_FACE_CONFIG';

    let liveOk = null;
    let faceOk = null;
    try {
      const live = await this.performLivenessCheck(loanApp.id);
      liveOk = Boolean(live?.success);
    } catch (err) {
      if (isFaceConfigError(err)) {
        console.warn('[KYC] Automatic liveness skipped:', err.message);
        return;
      }
      console.error('[KYC] Automatic liveness failed:', err.message);
    }
    try {
      const face = await this.performFaceMatch(loanApp.id);
      faceOk = Boolean(face?.success);
    } catch (err) {
      if (isFaceConfigError(err)) {
        console.warn('[KYC] Automatic face match skipped:', err.message);
        return;
      }
      console.error('[KYC] Automatic face match failed:', err.message);
    }

    try {
      const { clearCache } = require('../../../middleware/cacheMiddleware');
      await clearCache(userId);
    } catch (_) {}
    try {
      const { clearApplicationDetailCache } = require('../../admin/services/applications/applicationCache');
      clearApplicationDetailCache(loanApp.id);
    } catch (_) {}

    if (liveOk === true && faceOk === true) return;
    if (liveOk !== false && faceOk !== false) return;

    let reason;
    if (liveOk === false && faceOk === false) {
      reason =
        'Your selfie did not pass the live-photo check and did not match your Aadhaar photo. Please retake it in bright light, facing the camera.';
    } else if (liveOk === false) {
      reason =
        'The live-selfie check did not pass. Please retake it in bright daylight, face the camera, and hold still.';
    } else {
      reason =
        'Your face did not match your Aadhaar photo. Please retake the selfie with your face clearly visible.';
    }
    await this._emailSelfieRetakeOnce(loanApp, reason);
  }

  async _emailSelfieRetakeOnce(loanApp, reason) {
    const selfie = await db.select(
      TABLES.SELFIE_UPLOADS,
      '*',
      'user_id = ? ORDER BY id DESC LIMIT 1',
      [loanApp.user_id]
    );
    if (!selfie) return;

    const alreadyVerified =
      String(selfie.face_match_status || '').toLowerCase() === 'matched' &&
      Number(selfie.liveness_check) === 1;
    if (alreadyVerified) return;

    const tokenStillValid =
      selfie.wf_reason_code === 'AUTO_SELFIE_RETAKE' &&
      selfie.magic_token &&
      selfie.magic_token_expires_at &&
      new Date(selfie.magic_token_expires_at) > new Date();
    if (tokenStillValid) return;

    const magicToken = crypto.randomBytes(32).toString('hex');
    const magicExpiresAt = moment().add(24, 'hours').format('YYYY-MM-DD HH:mm:ss');
    const retakeUrl = `${process.env.FRONTEND_URL || 'https://loan.lendigomicrocare.com'}/verify-selfie?token=${magicToken}`;
    const message =
      reason || 'Your selfie photo did not pass the check. Please retake it using the link sent to your email.';

    await db.update(
      TABLES.SELFIE_UPLOADS,
      {
        magic_token: magicToken,
        magic_token_expires_at: magicExpiresAt,
        wf_reason_code: 'AUTO_SELFIE_RETAKE',
        wf_customer_message: message,
        wf_status: 'RETRY_ALLOWED',
        updated_at: getDbTimestamp(),
      },
      'id = ?',
      [selfie.id]
    );

    const user = await db.select(TABLES.USER_PROFILES, 'full_name, personal_email', 'user_id = ?', [loanApp.user_id]);
    const account = await db.select(TABLES.USERS, 'email', 'id = ?', [loanApp.user_id]);
    const email = user?.personal_email || account?.email;
    if (!email) return;

    const rabbitmqService = require('../../../services/infra/rabbitmqService');
    const notificationService = require('../../../services/notification/notificationService');
    const { MESSAGE_TYPES } = require('../../../config/queues');
    const emailPayload = {
      userEmail: email,
      userName: user?.full_name || 'User',
      applicationNumber: publicLoanRef(loanApp) || digioReferenceId(loanApp, loanApp.id),
      reason: message,
      retakeUrl,
    };

    try {
      const queued = rabbitmqService.publishNotification(MESSAGE_TYPES.SELFIE_RETAKE, emailPayload);
      if (!queued) {
        await notificationService.sendSelfieRetakeEmail(
          emailPayload.userEmail,
          emailPayload.userName,
          emailPayload.applicationNumber,
          emailPayload.reason,
          emailPayload.retakeUrl
        );
      }
      console.log(`[KYC/Selfie] Automatic retake email queued for ${email}`);
    } catch (err) {
      console.error('[KYC/Selfie] Failed to send automatic retake email', err.message);
    }
  }

  /**
   * Validate a Magic Selfie Token
   */
  async magicVerifyToken(token) {
    if (!token) throw new Error('Magic token is required');

    const selfie = await db.select(
      TABLES.SELFIE_UPLOADS, 
      '*', 
      'magic_token = ? AND magic_token_expires_at > NOW() ORDER BY id DESC LIMIT 1', 
      [token]
    );

    if (!selfie) {
      throw new Error('This verification link is invalid or has expired.');
    }

    const profile = await db.select(TABLES.USER_PROFILES, 'full_name', 'user_id = ?', [selfie.user_id]);
    return {
      valid: true,
      name: profile?.full_name || 'Customer',
      userId: selfie.user_id
    };
  }

  /**
   * Upload Selfie via Passwordless Magic Link
   */
  async magicUploadSelfie(token, file, geo = { latitude: null, longitude: null }) {
    if (!token) throw new Error('Magic token is required');
    if (!file) throw new Error('Selfie image file is required');

    // 1. Fetch and validate selfie record
    const selfie = await db.select(
      TABLES.SELFIE_UPLOADS, 
      '*', 
      'magic_token = ? AND magic_token_expires_at > NOW() ORDER BY id DESC LIMIT 1', 
      [token]
    );

    if (!selfie) {
      throw new Error('This verification link is invalid or has expired.');
    }

    const userId = selfie.user_id;

    // 2. Fetch active loan application
    const loanApp = await db.select(
      TABLES.LOAN_APPLICATIONS, 
      '*', 
      'user_id = ? ORDER BY id DESC LIMIT 1', 
      [userId]
    );
    if (!loanApp) throw new Error('Active application not found for this user.');

    // 🛡️ READ-ONLY WORKFLOW GUARD (Check if application is terminal)
    if (['rejected', 'offer_rejected', 'closed'].includes(loanApp.application_status)) {
       throw new Error(`This application is in a terminal state (${loanApp.application_status.replace(/_/g, ' ')}) and cannot be modified.`);
    }

    if (selfie.cloudinary_public_id) {
      await s3Service.deleteObject(selfie.cloudinary_public_id).catch(console.error);
    }

    const selfieUrl = file.path;
    const publicId = file.filename;

    // 4. Save new selfie, reset workflow (fresh retake via email link), nullify magic token
    const selfieData = {
      selfie_url: selfieUrl,
      cloudinary_public_id: publicId,
      verification_status: 'pending',
      face_match_status: 'pending',
      face_match_score: null,
      face_match_response: null,
      liveness_check: 0,
      liveness_response: null,
      wf_status: 'RETRY_ALLOWED',
      wf_retry_count: 0,
      wf_max_retry: selfie.wf_max_retry || 5,
      wf_reason_code: null,
      wf_customer_message: null,
      wf_failed_at: null,
      wf_source: 'MAGIC_SELFIE_RETAKE',
      latitude: geo.latitude || null,
      longitude: geo.longitude || null,
      uploaded_at: getDbTimestamp(),
      updated_at: getDbTimestamp(),
    };

    await db.update(TABLES.SELFIE_UPLOADS, selfieData, 'id = ?', [selfie.id]);

    // 5. Update application step status
    await updateApplicationStep(userId, 'selfie', STEP_STATUS.COMPLETED);

    // 6. Trigger automated, real-time KYC pipeline evaluations in the background
    console.log(`[MagicSelfie] Triggering automated liveness check and face match for app ${loanApp.id}...`);
    try {
      // Execute liveness check first
      const livenessResult = await this.performLivenessCheck(loanApp.id);
      
      // Execute face match check second
      const faceMatchResult = await this.performFaceMatch(loanApp.id);

      const success = livenessResult.success && faceMatchResult.success;

      // Clear Cache so user and admin see updated status immediately
      try {
        const { clearCache } = require('../../../middleware/cacheMiddleware');
        await clearCache(userId);
      } catch (e) {}

      try {
        const { clearApplicationDetailCache } = require('../../admin/services/applications/applicationCache');
        clearApplicationDetailCache(loanApp.id);
      } catch (_) {}

      const faceOk = faceMatchResult.success;
      const liveOk = livenessResult.success;

      // Keep magic link active for retry when only liveness fails (face already matched ID)
      if (!success) {
        const retryUpdate = {
          magic_token: token,
          magic_token_expires_at: selfie.magic_token_expires_at,
          updated_at: getDbTimestamp(),
        };
        if (faceOk && !liveOk) {
          retryUpdate.wf_retry_count = 0;
          retryUpdate.wf_status = 'RETRY_ALLOWED';
          retryUpdate.face_match_status = FACE_MATCH_STATUS.MATCHED;
          retryUpdate.face_match_score = faceMatchResult.matchScore;
        }
        await db.update(TABLES.SELFIE_UPLOADS, retryUpdate, 'id = ?', [selfie.id]);
      } else {
        await db.update(
          TABLES.SELFIE_UPLOADS,
          { magic_token: null, magic_token_expires_at: null, updated_at: getDbTimestamp() },
          'id = ?',
          [selfie.id]
        );
      }

      let customerMessage;
      if (success) {
        customerMessage = 'Selfie uploaded and fully verified successfully!';
      } else if (faceOk && !liveOk) {
        customerMessage =
          'Your photo matches your Aadhaar. The live-selfie check did not pass — please try again in bright daylight, face the camera directly, and hold still for one second.';
      } else if (!faceOk && liveOk) {
        customerMessage =
          'Live check passed but your face did not match your ID photo. Please try again with your face clearly visible.';
      } else {
        customerMessage =
          'We could not verify this photo automatically. Please try again in good light or wait for our team to call you.';
      }

      return {
        status: 'uploaded',
        applicationId: loanApp.id,
        selfieUrl,
        liveness: liveOk ? 'PASSED' : 'FAILED',
        faceMatch: faceOk ? 'PASSED' : 'FAILED',
        matchScore: faceMatchResult.matchScore,
        livenessDetail: livenessResult.message,
        canRetrySameLink: !success,
        verified: success,
        message: customerMessage,
      };
    } catch (pipelineErr) {
      console.error('[MagicSelfie] Pipeline background trigger failed:', pipelineErr.message);
      const friendly =
        pipelineErr.message?.includes('Maximum selfie verification retries')
          ? 'Your new selfie was saved. Our team will review it shortly — you do not need to upload again.'
          : 'Your selfie was saved. Automatic checks could not finish — our team will review it.';
      try {
        const { clearApplicationDetailCache } = require('../../admin/services/applications/applicationCache');
        clearApplicationDetailCache(loanApp.id);
      } catch (_) {}

      return {
        status: 'uploaded',
        applicationId: loanApp.id,
        selfieUrl,
        verified: false,
        message: friendly
      };
    }
  }

  /**
   * Penny Drop Verification (Bank Account Verification) via Digitap Guide v2.2.6
   * @param {String} applicationId - Internal application ID
   */
  async verifyPennyDrop(applicationId) {
    // One round-trip: loan + preferred bank (primary first), then parallel name lookups.
    const joined = await db.query(
      `
      SELECT
        la.user_id AS loan_user_id,
        la.lead_id,
        la.loan_account_number,
        la.application_status,
        dbd.*
      FROM ${TABLES.LOAN_APPLICATIONS} la
      LEFT JOIN ${TABLES.DISBURSAL_BANK_DETAILS} dbd
        ON dbd.user_id = la.user_id
       AND dbd.id = (
         SELECT b2.id
         FROM ${TABLES.DISBURSAL_BANK_DETAILS} b2
         WHERE b2.user_id = la.user_id
         ORDER BY b2.is_primary DESC, b2.id ASC
         LIMIT 1
       )
      WHERE la.id = ?
      LIMIT 1
      `,
      [applicationId]
    );
    if (!joined) throw new Error('Application not found');

    if (['rejected', 'offer_rejected', 'closed'].includes(joined.application_status)) {
      throw new Error(
        `This application is in a terminal state (${String(joined.application_status).replace(/_/g, ' ')}) and cannot be modified.`
      );
    }

    const loanApp = {
      user_id: joined.loan_user_id,
      lead_id: joined.lead_id,
      loan_account_number: joined.loan_account_number,
    };
    const userId = loanApp.user_id;

    // Must be the primary-preferring row — every read path shows that one.
    if (!joined.id) throw new Error('Bank details not found for this application');
    const bankDetails = joined;

    if (bankDetails.wf_status === 'BLOCKED') {
      throw new Error(
        'Maximum bank verification retries exceeded. Use Mark verified (manual), or Edit bank (which resets retries) and try again later. Digitap may also block the same account+IFSC for 24 hours (digi:01).'
      );
    }

    const alreadyVerified =
      Number(bankDetails.is_verified) === 1 ||
      Number(bankDetails.is_manual_verified) === 1 ||
      String(bankDetails.penny_drop_status || '').toLowerCase() === 'success';

    if (alreadyVerified) {
      return {
        status: 'success',
        requestId: bankDetails.penny_drop_ref || null,
        verified: true,
        bank_verified: true,
        is_verified: 1,
        alreadyVerified: true,
        fuzzyMatchScore: bankDetails.fuzzy_match_score ?? null,
        bankMatchedName: bankDetails.bank_matched_name || null,
        message: 'Bank account already verified',
        wf_status: bankDetails.wf_status || 'VERIFIED',
        wf_customer_message: null,
        wf_retry_count: bankDetails.wf_retry_count || 0,
        wf_max_retry: bankDetails.wf_max_retry || 3,
        penny_drop_status: 'success',
        user_id: userId,
        userId,
      };
    }

    const [ekyc, profile] = await Promise.all([
      db.select(TABLES.EKYC_VERIFICATIONS, 'aadhaar_name', 'user_id = ?', [userId]),
      db.select(TABLES.USER_PROFILES, 'full_name', 'user_id = ?', [userId]),
    ]);
    const beneficiaryName =
      ekyc?.aadhaar_name ||
      profile?.full_name ||
      bankDetails.account_holder_name ||
      null;

    const loanRef =
      publicLoanRef(loanApp) || digioReferenceId(loanApp, applicationId) || String(applicationId);
    const clientRefNum = `${loanRef}-pd-${Date.now()}`.replace(/[\^&%?#/]/g, '-').slice(0, 64);

    let pennyResult;
    try {
      pennyResult = await digitapPennyDropService.checkValid({
        ifsc: bankDetails.ifsc_code,
        accNo: bankDetails.account_number,
        benificiaryName: beneficiaryName,
        paymentMode: config.digitapPennyPaymentMode || 'IMPSPENNY',
        clientRefNum,
      });
    } catch (apiErr) {
      const digitapBody = apiErr.digitap || null;
      const errCode =
        apiErr.code ||
        digitapBody?.errorCode ||
        digitapBody?.model?.subCode ||
        'DIGITAP_PENNY_ERROR';
      const errDesc = getBankErrorDescription(
        errCode,
        apiErr.message || digitapBody?.message || 'Penny Drop Failed'
      );
      const currentRetryCount = (bankDetails.wf_retry_count || 0) + 1;
      const maxRetry = bankDetails.wf_max_retry || 3;
      const newWfStatus = currentRetryCount >= maxRetry ? 'BLOCKED' : 'RETRY_ALLOWED';
      const wfCustomerMessage = `We could not verify your bank account. Reason: ${errDesc}. Please check your Account Number and IFSC Code.`;

      await db.update(
        'tbl_disbursal_bank_details',
        {
          penny_drop_status: 'failed',
          penny_drop_ref: digitapBody?.model?.transactionId || clientRefNum,
          penny_drop_response: JSON.stringify(digitapBody || { error: apiErr.message }),
          is_verified: 0,
          wf_status: newWfStatus,
          wf_reason_code: String(errCode),
          wf_customer_message: wfCustomerMessage,
          wf_retry_count: currentRetryCount,
          wf_max_retry: maxRetry,
          wf_editable_fields: JSON.stringify(['accountNumber', 'ifscCode']),
          wf_source: 'DIGITAP_PENNY_DROP',
          wf_failed_at: getDbTimestamp(),
          updated_at: getDbTimestamp(),
        },
        'id = ?',
        [bankDetails.id]
      );

      await logVerificationAudit(
        loanApp.user_id,
        applicationId,
        'BANK',
        bankDetails.id,
        'API_FAILED',
        newWfStatus,
        String(errCode),
        digitapBody || { message: apiErr.message }
      );

      return {
        status: 'failed',
        requestId: digitapBody?.model?.transactionId || clientRefNum,
        verified: false,
        bank_verified: false,
        is_verified: 0,
        penny_drop_status: 'failed',
        fuzzyMatchScore: 0,
        bankMatchedName: null,
        message: errDesc,
        wf_status: newWfStatus,
        wf_customer_message: wfCustomerMessage,
        wf_retry_count: currentRetryCount,
        wf_max_retry: maxRetry,
        user_id: userId,
        userId,
      };
    }

    // Ambiguous digi:02 — one status poll before treating as failed
    if (
      !pennyResult.success &&
      pennyResult.recommendedAction === 'AC_RETRY_TXN' &&
      (pennyResult.subCode === 'digi:02' || String(pennyResult.subCode || '').includes('02')) &&
      (pennyResult.transactionId || clientRefNum)
    ) {
      try {
        const polled = await digitapPennyDropService.checkStatus({
          transactionId: pennyResult.transactionId || undefined,
          clientRefNum: pennyResult.transactionId ? undefined : clientRefNum,
        });
        if (polled?.success || polled?.status) {
          pennyResult = polled;
        }
      } catch (pollErr) {
        console.warn('[KYC/PennyDrop] check-status poll skipped:', pollErr.message);
      }
    }

    const isSuccess = pennyResult.success === true;
    const fuzzyScore =
      pennyResult.matchingScore == null || Number.isNaN(pennyResult.matchingScore)
        ? 0
        : Number(pennyResult.matchingScore);
    const bankMatchedName = pennyResult.beneficiaryName || null;

    let wfReasonCode = null;
    let wfCustomerMessage = null;
    let errorMessage = 'Bank Account Verified Successfully (Penny Drop)';

    if (!isSuccess) {
      wfReasonCode =
        pennyResult.subCode ||
        pennyResult.errorCode ||
        pennyResult.code ||
        'PENNY_DROP_FAILED';
      const bankDesc = getBankErrorDescription(
        wfReasonCode,
        pennyResult.desc || pennyResult.message || 'Penny Drop Failed'
      );
      errorMessage = bankDesc;
      const retryHint =
        pennyResult.recommendedAction === 'AC_RETRY_TXN'
          ? ' You can try again shortly.'
          : ' Please check your Account Number and IFSC Code.';
      wfCustomerMessage = `We could not verify your bank account. Reason: ${bankDesc}.${retryHint}`;
    } else if (pennyResult.isNameMatch === false && fuzzyScore > 0 && fuzzyScore < 70) {
      // Digitap may still return SUCCESS with low name score depending on product config;
      // keep verified but surface score for staff review (threshold documented as 70).
      wfCustomerMessage = null;
    }

    let currentRetryCount = bankDetails.wf_retry_count || 0;
    const maxRetry = bankDetails.wf_max_retry || 3;

    if (!isSuccess) {
      currentRetryCount += 1;
    }

    const newWfStatus = isSuccess
      ? 'VERIFIED'
      : currentRetryCount >= maxRetry
        ? 'BLOCKED'
        : 'RETRY_ALLOWED';

    const updateData = {
      penny_drop_status: isSuccess ? 'success' : 'failed',
      penny_drop_ref: pennyResult.transactionId || clientRefNum,
      penny_drop_response: JSON.stringify(pennyResult.raw || pennyResult),
      is_verified: isSuccess ? 1 : 0,
      bank_matched_name: bankMatchedName,
      fuzzy_match_score: fuzzyScore,
      wf_status: newWfStatus,
      wf_reason_code: wfReasonCode,
      wf_customer_message: wfCustomerMessage,
      wf_retry_count: currentRetryCount,
      wf_max_retry: maxRetry,
      wf_editable_fields: JSON.stringify(['accountNumber', 'ifscCode']),
      wf_source: 'DIGITAP_PENNY_DROP',
      updated_at: getDbTimestamp(),
    };

    if (isSuccess) updateData.wf_verified_at = getDbTimestamp();
    else updateData.wf_failed_at = getDbTimestamp();

    try {
      const { bankFingerprint } = require('../../../utils/fraud/bankFingerprint');
      const fp = bankFingerprint(bankDetails);
      if (fp) updateData.account_fingerprint = fp;
    } catch (_) {
      /* optional */
    }

    try {
      await db.update('tbl_disbursal_bank_details', updateData, 'id = ?', [bankDetails.id]);
    } catch (updErr) {
      if (String(updErr.message || '').includes('account_fingerprint')) {
        delete updateData.account_fingerprint;
        await db.update('tbl_disbursal_bank_details', updateData, 'id = ?', [bankDetails.id]);
      } else {
        throw updErr;
      }
    }

    await logVerificationAudit(
      loanApp.user_id,
      applicationId,
      'BANK',
      bankDetails.id,
      isSuccess ? 'API_VERIFIED' : 'API_FAILED',
      newWfStatus,
      wfReasonCode,
      pennyResult.raw || pennyResult
    );

    // Fraud engine hook on penny result
    try {
      const fraudDetectionService = require('../../../services/fraud/fraudDetectionService');
      const riskService = require('../../../services/audit/riskService');
      await riskService.checkLinkage(loanApp.user_id, {
        bankAccount: bankDetails.account_number,
        bankIfsc: bankDetails.ifsc_code,
        bankFingerprint: updateData.account_fingerprint,
      });
      await fraudDetectionService.evaluate({
        userId: loanApp.user_id,
        loanApplicationId: applicationId,
        stage: 'bank',
        context: {
          bank: { ...bankDetails, ...updateData },
          fuzzyMatchScore: fuzzyScore,
        },
      });
    } catch (fraudErr) {
      console.warn('[KYC/PennyDrop] Fraud evaluate skipped:', fraudErr.message);
    }

    if (isSuccess) {
      await updateApplicationStep(
        loanApp.user_id,
        'disbursal_bank',
        STEP_STATUS.COMPLETED,
        applicationId
      );

      // If e-sign is already completed, auto-trigger mandate registration
      try {
        const currentApp = await db.select(TABLES.LOAN_APPLICATIONS, 'application_status', 'id = ?', [applicationId]);
        if (currentApp && ['esign_completed', 'mandate_pending'].includes(currentApp.application_status)) {
          const mandateService = require('./mandateService');
          await mandateService.initiateMandateAfterEsign(applicationId, 'NACH');
        }
      } catch (mandateTriggerErr) {
        console.warn('[KYC/PennyDrop] Auto-trigger mandate failed:', mandateTriggerErr.message);
      }
    }

    try {
      const { clearApplicationDetailCache } = require('../../admin/services/applications/applicationCache');
      clearApplicationDetailCache(applicationId);
    } catch (_) {}

    return {
      status: isSuccess ? 'success' : 'failed',
      requestId: pennyResult.transactionId || clientRefNum,
      verified: isSuccess,
      bank_verified: isSuccess,
      is_verified: isSuccess ? 1 : 0,
      penny_drop_status: isSuccess ? 'success' : 'failed',
      fuzzyMatchScore: fuzzyScore,
      bankMatchedName,
      isNameMatch: pennyResult.isNameMatch,
      message: errorMessage,
      wf_status: newWfStatus,
      wf_customer_message: wfCustomerMessage,
      wf_retry_count: currentRetryCount,
      wf_max_retry: maxRetry,
      user_id: userId,
      userId,
    };
  }

  /**
   * Perform Face Match (Digio when configured; Digitap only if DIGITAP_FACE_LIVE_ENABLED)
   */
  async performFaceMatch(applicationId) {
    await this.checkApplicationNotTerminal(applicationId);

    const loanApp = await db.select(TABLES.LOAN_APPLICATIONS, '*', 'id = ?', [applicationId]);
    if (!loanApp) throw new Error('Application not found');

    const selfie = await db.select(TABLES.SELFIE_UPLOADS, '*', 'user_id = ? ORDER BY id DESC LIMIT 1', [loanApp.user_id]);
    if (!selfie || !selfie.selfie_url) throw new Error('No selfie found');

    if (String(selfie.face_match_status || '').toLowerCase() === FACE_MATCH_STATUS.MATCHED) {
      return {
        success: true,
        matchScore: selfie.face_match_score,
        message: 'Face already matched',
        alreadyVerified: true,
        wf_status: selfie.wf_status || 'VERIFIED',
        wf_customer_message: null,
        wf_retry_count: selfie.wf_retry_count || 0,
        wf_max_retry: selfie.wf_max_retry || 5,
        userId: loanApp.user_id,
      };
    }

    if (selfie.wf_status === 'BLOCKED') {
      throw new Error('Maximum selfie verification retries exceeded. Please contact support.');
    }

    const ekycData = await db.select(TABLES.EKYC_VERIFICATIONS, '*', 'user_id = ? ORDER BY created_at DESC LIMIT 1', [loanApp.user_id]);
    let referencePhotoUrl = ekycData?.aadhaar_photo_url;

    if (!referencePhotoUrl && ekycData?.verification_response) {
      try {
        const resp = JSON.parse(ekycData.verification_response);
        referencePhotoUrl = resp.photo || resp.aadhaar_photo_url || resp.photo_link;
      } catch (e) {}
    }

    if (!referencePhotoUrl) throw new Error('No reference photo found');

    const [selfieBuffer, referenceBuffer] = await Promise.all([
      fetchImageBuffer(selfie.selfie_url),
      fetchImageBuffer(referencePhotoUrl),
    ]);

    const clientRefNum = `FM-${digioReferenceId(loanApp, applicationId)}-${Date.now()}`;
    let result;
    let wfSource = 'DIGIO_FACE_MATCH';

    if (config.digioFaceLiveEnabled && !config.digitapFaceLiveEnabled) {
      result = await digioService.faceMatch(
        selfieBuffer,
        'selfie.jpg',
        referenceBuffer,
        'reference.jpg',
        70,
        clientRefNum
      );
      wfSource = 'DIGIO_FACE_MATCH';
    } else if (config.digitapFaceLiveEnabled) {
      result = await digitapFaceService.faceMatch({
        selfieBuffer,
        selfieName: 'selfie.jpg',
        cardBuffer: referenceBuffer,
        cardName: 'reference.jpg',
        clientRefNum,
      });
      wfSource = 'DIGITAP_FACE_MATCH';
    } else {
      throw new Error('Face match provider is not configured (set Digio credentials or DIGITAP_FACE_LIVE_ENABLED)');
    }

    let matchScore = Number(result?.match_score ?? 0);
    const matchResult = (result?.match_result || result?.result || '').toString().toLowerCase();
    let isMatch =
      result?.is_match === true ||
      matchScore >= FACE_MATCH_THRESHOLD ||
      ['matched', 'match', 'pass', 'passed', 'success'].includes(matchResult);
    let errorMessage = isMatch
      ? 'Face Match Successful'
      : result?.message || result?.match_result_description || result?.error_msg || 'Face Match Failed';

    let currentRetryCount = selfie.wf_retry_count || 0;
    let maxRetry = selfie.wf_max_retry || 5;

    if (!isMatch) {
      currentRetryCount += 1;
    }

    if (!isMatch && currentRetryCount > maxRetry) {
      currentRetryCount = maxRetry;
    }

    let newWfStatus = isMatch ? 'VERIFIED' : currentRetryCount >= maxRetry ? 'BLOCKED' : 'RETRY_ALLOWED';
    let wfReasonCode = isMatch ? null : 'FACE_MATCH_FAILED';
    let wfCustomerMessage = isMatch
      ? null
      : errorMessage === 'Face Match Failed'
        ? `Face Match Failed. Please upload a clear selfie.`
        : `Face Match Failed: ${errorMessage}. Please upload a clear selfie.`;

    const updateData = {
      face_match_score: matchScore,
      face_match_status: isMatch ? FACE_MATCH_STATUS.MATCHED : FACE_MATCH_STATUS.NOT_MATCHED,
      face_match_response: JSON.stringify(result.raw || result),
      wf_status: newWfStatus,
      wf_reason_code: wfReasonCode,
      wf_customer_message: wfCustomerMessage,
      wf_retry_count: currentRetryCount,
      wf_max_retry: maxRetry,
      wf_editable_fields: JSON.stringify(['selfieImage']),
      wf_source: wfSource,
      updated_at: getDbTimestamp(),
    };

    if (isMatch) updateData.wf_verified_at = getDbTimestamp();
    else updateData.wf_failed_at = getDbTimestamp();

    await db.update(TABLES.SELFIE_UPLOADS, updateData, 'id = ?', [selfie.id]);

    await logVerificationAudit(
      loanApp.user_id,
      applicationId,
      'SELFIE_FACE_MATCH',
      selfie.id,
      isMatch ? 'API_VERIFIED' : 'API_FAILED',
      newWfStatus,
      wfReasonCode,
      result.raw || result
    );

    return {
      success: isMatch,
      matchScore,
      message: isMatch ? 'Face Match Successful' : errorMessage,
      wf_status: newWfStatus,
      wf_customer_message: wfCustomerMessage,
      wf_retry_count: currentRetryCount,
      wf_max_retry: maxRetry,
      digitap: result,
      digio: result,
      userId: loanApp.user_id,
    };
  }

  /**
   * Perform Liveness Check (Digio when configured; Digitap only if DIGITAP_FACE_LIVE_ENABLED)
   */
  async performLivenessCheck(applicationId) {
    await this.checkApplicationNotTerminal(applicationId);

    const loanApp = await db.select(TABLES.LOAN_APPLICATIONS, '*', 'id = ?', [applicationId]);
    if (!loanApp) throw new Error('Application not found');

    const selfie = await db.select(TABLES.SELFIE_UPLOADS, '*', 'user_id = ? ORDER BY id DESC LIMIT 1', [loanApp.user_id]);
    if (!selfie || !selfie.selfie_url) throw new Error('No selfie found');

    if (Number(selfie.liveness_check) === 1) {
      let livenessResult = 'PASS';
      let livenessScore = null;
      try {
        const parsed = typeof selfie.liveness_response === 'string'
          ? JSON.parse(selfie.liveness_response)
          : selfie.liveness_response;
        livenessResult = parsed?.liveness_result || parsed?.result || 'PASS';
        livenessScore = parsed?.liveness_score ?? parsed?.liveness_confidence ?? null;
      } catch (_) { /* use defaults */ }
      return {
        success: true,
        message: 'Liveness already verified',
        alreadyVerified: true,
        livenessResult,
        livenessScore,
        matchScore: selfie.face_match_score,
        liveness_check: 1,
        wf_status: selfie.wf_status || 'VERIFIED',
        wf_customer_message: null,
        wf_retry_count: selfie.wf_retry_count || 0,
        wf_max_retry: selfie.wf_max_retry || 5,
        userId: loanApp.user_id,
      };
    }

    if (selfie.wf_status === 'BLOCKED') {
      throw new Error('Maximum selfie verification retries exceeded. Please contact support.');
    }

    const selfieBuffer = await fetchImageBuffer(selfie.selfie_url);
    const clientRefNum = `LV-${digioReferenceId(loanApp, applicationId)}-${Date.now()}`;
    let result;
    let wfSource = 'DIGIO_LIVENESS';

    if (config.digioFaceLiveEnabled && !config.digitapFaceLiveEnabled) {
      result = await digioService.livenessCheck(selfieBuffer, 'selfie.jpg', clientRefNum);
      wfSource = 'DIGIO_LIVENESS';
    } else if (config.digitapFaceLiveEnabled) {
      result = await digitapFaceService.checkLiveness({
        imageBuffer: selfieBuffer,
        fileName: 'selfie.jpg',
        clientRefNum,
      });
      wfSource = 'DIGITAP_LIVENESS';
    } else {
      throw new Error('Liveness provider is not configured (set Digio credentials or DIGITAP_FACE_LIVE_ENABLED)');
    }

    const isLive = result?.is_live === true || result?.liveness_result === 'PASS';
    const livenessScore = result?.liveness_score ?? result?.liveness_confidence ?? null;
    const livenessResult = result?.liveness_result || result?.result || (isLive ? 'PASS' : 'FAIL');
    let livenessMessage = isLive
      ? livenessScore != null
        ? `Liveness Check Passed (score ${livenessScore})`
        : 'Liveness Check Passed'
      : result?.message ||
        result?.liveness_result_description ||
        (Array.isArray(result?.liveness_errors) && result.liveness_errors.length
          ? result.liveness_errors.join('; ')
          : null) ||
        'Liveness Check Failed';

    let currentRetryCount = selfie.wf_retry_count || 0;
    let maxRetry = selfie.wf_max_retry || 5;

    if (!isLive) {
      currentRetryCount += 1;
    }

    if (!isLive && currentRetryCount > maxRetry) {
      currentRetryCount = maxRetry;
    }

    let newWfStatus = isLive ? 'VERIFIED' : currentRetryCount >= maxRetry ? 'BLOCKED' : 'RETRY_ALLOWED';
    let wfReasonCode = isLive ? null : 'LIVENESS_FAILED';
    let wfCustomerMessage = isLive
      ? null
      : livenessMessage === 'Liveness Check Failed'
        ? `Liveness Check Failed. Please retake your selfie in a well-lit area.`
        : `Liveness Check Failed: ${livenessMessage}. Please retake your selfie in a well-lit area.`;

    const updateData = {
      liveness_check: isLive ? 1 : 0,
      liveness_response: JSON.stringify(result.raw || result),
      wf_status: newWfStatus,
      wf_reason_code: wfReasonCode,
      wf_customer_message: wfCustomerMessage,
      wf_retry_count: currentRetryCount,
      wf_max_retry: maxRetry,
      wf_editable_fields: JSON.stringify(['selfieImage']),
      wf_source: wfSource,
      updated_at: getDbTimestamp(),
    };

    if (isLive) updateData.wf_verified_at = getDbTimestamp();
    else updateData.wf_failed_at = getDbTimestamp();

    await db.update(TABLES.SELFIE_UPLOADS, updateData, 'id = ?', [selfie.id]);

    await logVerificationAudit(
      loanApp.user_id,
      applicationId,
      'SELFIE_LIVENESS',
      selfie.id,
      isLive ? 'API_VERIFIED' : 'API_FAILED',
      newWfStatus,
      wfReasonCode,
      result.raw || result
    );

    return {
      success: isLive,
      message: livenessMessage,
      livenessResult,
      livenessScore,
      matchScore: selfie.face_match_score,
      liveness_check: isLive ? 1 : 0,
      wf_status: newWfStatus,
      wf_customer_message: wfCustomerMessage,
      wf_retry_count: currentRetryCount,
      wf_max_retry: maxRetry,
      digitap: result,
      digio: result, // alias for older UI readers
      userId: loanApp.user_id,
    };
  }

  /**
   * Employment Verification — Digio UAN when configured; Digitap UAN-Advanced V3 only if still live.
   * Digio does not support mobile→UAN lookup.
   */
  async verifyEmployment(applicationId, type, identifier, uanHistory = 'YES', options = {}) {
    await this.checkApplicationNotTerminal(applicationId);
    
    const loanApp = await db.select('tbl_loan_applications', '*', 'id = ?', [applicationId]);
    if (!loanApp) throw new Error('Application not found');

    const lookupType = String(type || 'UAN').toUpperCase() === 'MOBILE' ? 'MOBILE' : 'UAN';
    const digits = String(identifier || '').replace(/\D/g, '');
    const forceRefresh = Boolean(options?.forceRefresh);
    const useDigioUan = Boolean(config.digioUanLiveEnabled) && !config.digitapEmploymentLiveEnabled;

    let lookupMobile = null;
    let targetUan = null;

    if (lookupType === 'MOBILE') {
      if (useDigioUan) {
        throw new Error(
          'Digio UAN verification requires a 12-digit UAN; mobile lookup is not available'
        );
      }
      lookupMobile = digits.length >= 10 ? digits.slice(-10) : digits;
      if (!/^\d{10}$/.test(lookupMobile)) {
        throw new Error('Mobile must be a valid 10-digit number');
      }
    } else {
      if (!/^\d{12}$/.test(digits)) {
        throw new Error('UAN must be exactly 12 digits');
      }
      targetUan = digits;
    }

    // 1. Freshness check: if not forcing refresh, check if we already have a recent successful verification (last 24 hours)
    if (!forceRefresh) {
      const existingWhere = lookupType === 'MOBILE'
        ? 'mobile_number = ? AND (application_id = ? OR user_id = ?) AND status = ? AND created_at >= DATE_SUB(NOW(), INTERVAL 24 HOUR)'
        : 'uan = ? AND (application_id = ? OR user_id = ?) AND status = ? AND created_at >= DATE_SUB(NOW(), INTERVAL 24 HOUR)';
      const existingParams = lookupType === 'MOBILE'
        ? [lookupMobile, applicationId, loanApp.user_id, 'success']
        : [targetUan, applicationId, loanApp.user_id, 'success'];

      const existing = await db.query(
        `SELECT * FROM tbl_uan_verifications WHERE ${existingWhere} ORDER BY id DESC LIMIT 1`,
        existingParams
      ).catch(() => null);

      if (existing) {
        let history = [];
        try {
          history = typeof existing.employment_history === 'string'
            ? JSON.parse(existing.employment_history)
            : existing.employment_history || [];
        } catch (_) {
          history = [];
        }
        let rawResponse = {};
        try {
          rawResponse = typeof existing.verification_response === 'string'
            ? JSON.parse(existing.verification_response)
            : existing.verification_response || {};
        } catch (_) {
          rawResponse = {};
        }

        const verifiedUan = existing.uan || targetUan || rawResponse.uan || null;
        const moonlighting = existing.moonlighting_detected ? 1 : 0;
        const extras = digitapEmploymentService.extractEmploymentExtras(rawResponse);

        return {
          success: true,
          uan: verifiedUan,
          employment_history: history,
          cached: true,
          data: {
            uan: verifiedUan,
            employment_history: history,
            moonlighting_detected: moonlighting,
            summary: extras.summary || rawResponse.summary || null,
            uan_list: extras.uan_list?.length ? extras.uan_list : (verifiedUan ? [verifiedUan] : []),
            basic_details_by_uan: extras.basic_details_by_uan || {},
            epfo_details: extras.epfo_details || null,
            name_dob_filtering_score: extras.name_dob_filtering_score ?? null,
            input_data: extras.input_data || (lookupMobile ? { mobile: lookupMobile } : { uan: targetUan }),
            result_code: rawResponse.result_code || 101,
            request_id: existing.unique_request_id || null,
            lookup_type: lookupType,
            user_id: loanApp.user_id,
            verified_at: existing.created_at,
          },
          moonlightingDetected: !!moonlighting,
          message: 'Employment verification retrieved from recent records'
        };
      }
    }

    // 2. In-flight request deduplication lock
    const inFlightKey = `${applicationId}:${lookupType}:${lookupType === 'MOBILE' ? lookupMobile : targetUan}`;
    if (IN_FLIGHT_EMPLOYMENT_VERIFICATIONS.has(inFlightKey)) {
      return await IN_FLIGHT_EMPLOYMENT_VERIFICATIONS.get(inFlightKey);
    }

    const verificationPromise = (async () => {
      const uniqueRequestId = `UAN_${digioReferenceId(loanApp, applicationId)}_${Date.now()}`.slice(0, 45);
      let mapped;

      if (useDigioUan) {
        const digioRaw = await digioService.verifyUan({
          type: 'UAN',
          identifier: targetUan,
          uan_history: uanHistory === 'NO' ? 'NO' : 'YES',
          unique_request_id: uniqueRequestId,
        });
        mapped = mapDigioUanResponse(digioRaw, targetUan, uniqueRequestId);
      } else if (lookupType === 'MOBILE') {
        mapped = await digitapEmploymentService.verifyUanAdvancedV3({
          mobile: lookupMobile,
          clientRefNum: uniqueRequestId,
        });
      } else {
        mapped = await digitapEmploymentService.verifyUanAdvancedV3({
          uan: targetUan,
          clientRefNum: uniqueRequestId,
        });
      }

      const employmentHistory = mapped.employment_history || [];
      const moonlightingDetected = mapped.moonlighting_detected ? 1 : 0;
      const verifiedUan = mapped.uan || (lookupType === 'UAN' ? targetUan : null);

      await db.insert('tbl_uan_verifications', {
        user_id: loanApp.user_id,
        application_id: applicationId,
        uan: verifiedUan,
        mobile_number: lookupMobile,
        unique_request_id: mapped.request_id || uniqueRequestId,
        status: 'success',
        employment_history: JSON.stringify(employmentHistory),
        moonlighting_detected: moonlightingDetected,
        verification_response: JSON.stringify(mapped.raw || mapped)
      });

      if (verifiedUan) {
        try {
          await db.update(
            'tbl_loan_applications',
            { uan: verifiedUan },
            'id = ?',
            [applicationId]
          );
        } catch (uanWriteErr) {
          // Non-blocking: tbl_uan_verifications is canonical. Missing la.uan column → run migration 136.
          console.warn(
            `[KYC] Could not denormalize UAN onto loan application ${applicationId}:`,
            uanWriteErr.message
          );
        }
      }

      try {
        const { clearApplicationDetailCache } = require('../../admin/services/applications/applicationCache');
        clearApplicationDetailCache(applicationId);
      } catch (_) {}

      return {
        success: true,
        uan: verifiedUan,
        employment_history: employmentHistory,
        data: {
          uan: verifiedUan,
          employment_history: employmentHistory,
          moonlighting_detected: moonlightingDetected,
          summary: mapped.summary || null,
          uan_list: mapped.uan_list || (verifiedUan ? [verifiedUan] : []),
          basic_details_by_uan: mapped.basic_details_by_uan || {},
          epfo_details: mapped.epfo_details || null,
          name_dob_filtering_score: mapped.name_dob_filtering_score ?? null,
          input_data: mapped.input_data || (lookupMobile ? { mobile: lookupMobile } : null),
          result_code: mapped.result_code,
          request_id: mapped.request_id || null,
          lookup_type: lookupType,
          user_id: loanApp.user_id,
        },
        moonlightingDetected: !!moonlightingDetected,
        message: 'Employment verification completed successfully'
      };
    })();

    IN_FLIGHT_EMPLOYMENT_VERIFICATIONS.set(inFlightKey, verificationPromise);
    try {
      return await verificationPromise;
    } finally {
      IN_FLIGHT_EMPLOYMENT_VERIFICATIONS.delete(inFlightKey);
    }
  }

  /**
   * Manual bank verification by staff (remark-gated, no DigiO call)
   */
  async manualVerifyBank(applicationId, adminId, remark) {
    if (!remark || String(remark).trim().length < 10) {
      throw new Error('A remark of at least 10 characters is required for manual bank verification');
    }

    const joined = await db.query(
      `
      SELECT
        la.user_id AS loan_user_id,
        la.application_status,
        dbd.id AS bank_id
      FROM ${TABLES.LOAN_APPLICATIONS} la
      LEFT JOIN ${TABLES.DISBURSAL_BANK_DETAILS} dbd
        ON dbd.user_id = la.user_id AND dbd.is_primary = 1
      WHERE la.id = ?
      LIMIT 1
      `,
      [applicationId]
    );
    if (!joined) throw new Error('Application not found');
    if (['rejected', 'offer_rejected', 'closed'].includes(joined.application_status)) {
      throw new Error(
        `This application is in a terminal state (${String(joined.application_status).replace(/_/g, ' ')}) and cannot be modified.`
      );
    }
    if (!joined.bank_id) throw new Error('Bank details not found for this application');

    const userId = joined.loan_user_id;

    await db.update(
      'tbl_disbursal_bank_details',
      {
        is_verified: 1,
        is_manual_verified: 1,
        verified_by: adminId,
        penny_drop_remark: String(remark).trim(),
        penny_drop_status: 'success',
        wf_status: 'VERIFIED',
        wf_reason_code: null,
        wf_customer_message: null,
        wf_retry_count: 0,
        wf_verified_at: getDbTimestamp(),
        wf_source: 'MANUAL',
      },
      'id = ?',
      [joined.bank_id]
    );

    // If e-sign is already completed, auto-trigger mandate registration
    try {
      if (['esign_completed', 'mandate_pending'].includes(joined.application_status)) {
        const mandateService = require('./mandateService');
        await mandateService.initiateMandateAfterEsign(applicationId, 'NACH', { adminId });
      }
    } catch (mandateTriggerErr) {
      console.warn('[KYC/manualVerifyBank] Auto-trigger mandate failed:', mandateTriggerErr.message);
    }

    try {
      const { clearApplicationDetailCache } = require('../../admin/services/applications/applicationCache');
      clearApplicationDetailCache(applicationId);
    } catch (_) {}

    return {
      success: true,
      verified: true,
      bank_verified: true,
      message: 'Bank account marked as verified (manual)',
      is_verified: 1,
      is_manual_verified: 1,
      penny_drop_status: 'success',
      user_id: userId,
      userId,
    };
  }

  /**
   * Staff edit IFSC / account number before penny-drop re-verify.
   * Resets verification flags so Verify bank (₹1) can run again.
   */
  async updateDisbursalBankDetails(applicationId, { ifscCode, accountNumber } = {}) {
    const { updateDisbursalBankRecord } = require('../../../services/bank/disbursalBankUpdateService');
    const result = await updateDisbursalBankRecord(
      applicationId,
      { ifscCode, accountNumber },
      { alwaysResetVerification: true }
    );
    return {
      ...result,
      message: 'Bank details updated. Click Verify bank (₹1) to confirm.',
    };
  }

  /**
   * Professional Verification
   */
  async verifyProfessional(applicationId, idType, profData) {
    await this.checkApplicationNotTerminal(applicationId);

    const loanApp = await db.select('tbl_loan_applications', '*', 'id = ?', [applicationId]);
    if (!loanApp) throw new Error('Application not found');

    const uniqueRequestId = `PROF_${digioReferenceId(loanApp, applicationId)}_${Date.now()}`;

    // 1. Call Digio API
    const response = await digioService.verifyProfessional(idType, {
      ...profData,
      unique_request_id: uniqueRequestId
    });

    const verificationStatus = response.status || 'success';

    // 2. Store in DB
    await db.insert('tbl_professional_verifications', {
      user_id: loanApp.user_id,
      application_id: applicationId,
      id_type: idType,
      membership_number: profData.membership_number || profData.identifier,
      cp_number: profData.cp_number,
      unique_request_id: uniqueRequestId,
      status: verificationStatus,
      verification_response: JSON.stringify(response)
    });

    return {
      success: true,
      data: {
        ...response,
        user_id: loanApp.user_id
      },
      message: 'Professional verification completed successfully'
    };
  }
}

module.exports = new KYCService();
module.exports.TABLES = TABLES;
module.exports.VERIFICATION_STATUS = VERIFICATION_STATUS;
module.exports.FACE_MATCH_STATUS = FACE_MATCH_STATUS;
