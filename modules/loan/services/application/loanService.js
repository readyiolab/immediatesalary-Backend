const db = require('../../../../config/database');
const TABLES = require('../../../../config/tables');
const { APPLICATION_STATUS, ELIGIBILITY_STATUS, STEP_STATUS } = require('../../../../config/constants');
const {
  calculateLoanDetails,
  calculateAge,
  isValidPAN,
  getDbTimestamp
} = require('../../../../utils/common/helpers');
const { enrichSelfieRecord, enrichKycRecord, resolveDisplayUrl } = require('../../../../utils/loan/mediaDisplay');
const { getPincodeDetails } = require('../../../../services/bank/externalApiService');
const moment = require('moment');
const breService = require('../../../bre/service/breservice');
const {
  normalizeEmail,
  assertPersonalEmailAvailableForUser,
  tryReleaseOrphanEmailClaims,
} = require('../../../../utils/identity/emailOwnership');
const eventService = require('../../../../services/audit/eventService');
const riskService = require('../../../../services/audit/riskService');
const bloomFilter = require('../../../../utils/identity/bloomFilterAdvanced');
const rabbitmqService = require('../../../../services/infra/rabbitmqService');
const assignmentService = require('../../../admin/services/applications/assignmentService');
const {
  buildCustomerOfferView,
  attachRevisionInfo,
  OFFER_VIEW_STATUSES,
  sanitizeCustomerFeeBreakdown,
} = require('../offer/offerService');
const { isOfferCustomerPhase, buildCustomerContext } = require('./customerDashboardContext');
const { assignLeadIds, assignLoanAccountNumber, shouldIssueLoanAccount } = require('../../../../utils/identity/customerIdentity');
const { assignCreditManagerOnSubmit } = require('../../../admin/services/allocation/creditAllocationService');
const { carryForwardReloanData, carryForwardReferences } = require('./reloanCarryForwardService');
const { authSmsOtpEnabled, authEmailOtpEnabled, vextroWhatsAppEnabled } = require('../../../../config/dotenvConfig');

const REPAYMENT_CUSTOMER_STATUSES = ['disbursed', 'closed', 'closed_without_full_penalty', 'defaulted'];

const CUSTOMER_APPLICATION_COLUMNS =
  'id, lead_id, loan_account_number, application_status, principal_amount, approved_amount, tenure_days, purpose, ' +
  'applied_interest_rate_daily, interest_rate_per_day, total_repayment_amount, total_deductions, ' +
  'disbursement_amount, fee_breakdown, due_date, created_at, submitted_at, disbursed_at, rejected_at, ' +
  'rejection_reason, offer_sent_at, offer_accepted_at, esign_status, mandate_status';

const CUSTOMER_KYC_COLUMNS =
  'id, kyc_type, verification_status, aadhaar_name, aadhaar_number_masked, aadhaar_dob, aadhaar_gender, verified_at';

function formatCustomerApplication(row) {
  if (!row) return null;
  const app = { ...row };
  if (app.fee_breakdown) {
    app.feeBreakdown = sanitizeCustomerFeeBreakdown(
      app.fee_breakdown,
      Number(app.approved_amount || app.principal_amount || 0),
      {
        total_deductions: app.total_deductions,
        disbursement_amount: app.disbursement_amount,
        total_repayment_amount: app.total_repayment_amount,
      }
    );
    delete app.fee_breakdown;
  }
  return app;
}
const {
  countPreviousLoans,
  attachNextPendingDueDate,
  attachNextPendingDueDates,
  fetchActiveApplication,
  fetchRepaymentAggregate,
  formatRepaymentSummary,
} = require('../../../../utils/loan/loanQueryHelpers');

const PROFILE_DASHBOARD_COLUMNS =
  'id, user_id, full_name, current_address, address, city, state, pincode, pancard, pancard_verified, personal_email, personal_email_verified, office_email, office_email_verified, mobile, dob, gender, employment_type, company_name, company_type, salary_mode, current_job_joining_date, total_work_experience_months, net_monthly_income, next_salary_date, max_loan_amount, max_tenure_days, profile_completion_percent, residence_since_months, eligibility_status, eligibility_checked_at, user_type, updated_at';

const KYC_DASHBOARD_COLUMNS =
  'id, user_id, kyc_type, verification_status, digio_request_id, digilocker_code, aadhaar_number_masked, aadhaar_name, aadhaar_dob, aadhaar_gender, aadhaar_address, aadhaar_photo_url, verified_at, created_at, updated_at';

const BANK_DASHBOARD_COLUMNS =
  'id, account_holder_name, account_number, account_number_masked, ifsc_code, bank_name, branch_name, account_type, upi_id, is_verified, penny_drop_status, is_manual_verified';

const SELFIE_DASHBOARD_COLUMNS =
  'id, selfie_url, verification_status, status, face_match_score, face_match_status, liveness_check, uploaded_at, created_at, updated_at, wf_status, wf_reason_code, wf_customer_message, wf_retry_count, wf_max_retry';

const BANK_STATEMENT_COLUMNS =
  'id, loan_application_id, bank_name, account_number, statement_url, file_format, fetch_type, analysis_status, uploaded_at, created_at';

function deriveBankStatementStatus(statement) {
  if (!statement) return null;
  if (statement.fetch_type === 'aa_fetch' && statement.analysis_status === 'completed') {
    return 'aa_received';
  }
  // Consent accepted / report still syncing — customer may continue
  if (statement.fetch_type === 'aa_fetch') {
    return 'aa_syncing';
  }
  if (statement.statement_url && (statement.fetch_type === 'upload' || !statement.fetch_type)) {
    return 'uploaded';
  }
  if (statement.statement_url) {
    return 'uploaded';
  }
  return 'pending';
}

function enrichBankStatement(statement) {
  if (!statement) return null;
  return { ...statement, status: deriveBankStatementStatus(statement) };
}

const SALARY_SLIP_COLUMNS =
  'id, loan_application_id, file_url, file_format, month_tag, verification_status, uploaded_at, created_at';

// ==========================================
// CONSTANTS — imported from config/constants.js & config/tables.js
// Module-specific constants remain here:
// ==========================================

const APPLICATION_STEPS = [
  { name: 'eligibility', label: 'Check Eligibility', order: 1 },
  { name: 'selfie', label: 'Selfie Upload', order: 2 },
  { name: 'ekyc', label: 'eKYC Verification', order: 3 },
  { name: 'reference', label: 'Reference Details', order: 4 },
  { name: 'disbursal_bank', label: 'Bank Account Details', order: 5 },
  { name: 'bank_statement', label: 'Bank Statement Upload', order: 6 },
  { name: 'review', label: 'Review Application', order: 7 },
  { name: 'esign', label: 'E-Sign Agreement', order: 8 }
];

/** Pre-submit onboarding steps (esign is post-offer). */
const PRE_SUBMIT_STEPS = APPLICATION_STEPS.filter((s) => s.name !== 'esign');

const EMPLOYMENT_MULTIPLIERS = {
  salaried: 0.7,
  default: 0.7,
};

const MAX_LOAN_AMOUNT = 50000;

// Lightweight in-memory cache for public loan settings (5-minute TTL)
let loanSettingsCache = null;
let loanSettingsCachedAt = 0;
const SETTINGS_CACHE_TTL_MS = 5 * 60 * 1000;

// ==========================================
// HELPER FUNCTIONS (same as before)
// ==========================================

async function calculateMaxLoanAmount(monthlyIncome, employmentType, userId = null, closedLoansCount = null) {
  // Product is salaried-only; always use salaried multiplier for new intake.
  let multiplier = EMPLOYMENT_MULTIPLIERS.salaried;

  // ✅ Loyalty Boost: Increase multiplier based on successfully closed loans
  let closedLoans = closedLoansCount;
  if (closedLoans === null && userId) {
    closedLoans = await db.count(
      TABLES.LOAN_APPLICATIONS,
      'user_id = ? AND application_status = ?',
      [userId, APPLICATION_STATUS.CLOSED]
    );
  }

  if (closedLoans && closedLoans > 0) {
    // 10% boost for each closed loan, max 50% boost
    const boost = Math.min(closedLoans * 0.1, 0.5);
    multiplier = multiplier * (1 + boost);
  }

  const calculated = monthlyIncome * multiplier;
  return Math.min(calculated, MAX_LOAN_AMOUNT);
}

async function calculateProfileCompletion(userId, applicationId = null) {
  // If applicationId not provided, try to find the current active/draft one
  if (!applicationId) {
    const currentApp = await db.select(
      TABLES.LOAN_APPLICATIONS,
      'id',
      'user_id = ? AND application_status = ?',
      [userId, APPLICATION_STATUS.DRAFT]
    );
    applicationId = currentApp?.id || null;
  }

  const whereClause = applicationId ? 'user_id = ? AND loan_application_id = ? AND step_status = ?' : 'user_id = ? AND step_status = ?';
  const params = applicationId ? [userId, applicationId, STEP_STATUS.COMPLETED] : [userId, STEP_STATUS.COMPLETED];

  const activeSteps = APPLICATION_STEPS.filter(s => s.name !== 'esign');
  const stepNames = activeSteps.map((s) => s.name);
  const placeholders = stepNames.map(() => '?').join(', ');

  const countRow = await db.query(
    `SELECT COUNT(DISTINCT step_name) AS completed_count
     FROM ${TABLES.APPLICATION_STEPS}
     WHERE ${whereClause} AND step_name IN (${placeholders})`,
    [...params, ...stepNames]
  );

  const completedCount = Number(countRow?.completed_count || 0);
  const totalSteps = activeSteps.length;

  return Math.round((completedCount / totalSteps) * 100);
}

const updateApplicationStep = async (userId, stepName, stepStatus, applicationId = null, options = {}) => {
  const step = APPLICATION_STEPS.find(s => s.name === stepName);
  if (!step) {
    throw new Error(`Invalid step: ${stepName}`);
  }

  // Auto-resolve applicationId if not provided
  if (!applicationId) {
    const currentApp = await hasActiveApplication(userId);
    applicationId = currentApp?.id || null;
  }

  // Late DigiLocker callbacks write IN_PROGRESS; they must not reopen a finished step
  if (stepStatus === STEP_STATUS.IN_PROGRESS) {
    const existing = await db.select(
      TABLES.APPLICATION_STEPS,
      'step_status',
      'user_id = ? AND step_name = ? AND loan_application_id <=> ?',
      [userId, stepName, applicationId]
    );
    if (existing?.step_status === STEP_STATUS.COMPLETED) return;
  }

  // Use upsert keyed on unique constraint (user_id, step_name, loan_application_id)
  // This ensures each application gets its own step records (returning users' old steps stay untouched)
  await db.upsert(TABLES.APPLICATION_STEPS, {
    user_id: userId,
    step_name: stepName,
    step_status: stepStatus,
    step_order: step.order,
    completed_at: stepStatus === STEP_STATUS.COMPLETED ? new Date() : null,
    loan_application_id: applicationId
  });

  if (stepStatus === STEP_STATUS.COMPLETED) {
    let completionPercent = options.completionPercent;
    // Skip redundant profile updates if caller is batching multiple step updates
    if (completionPercent === undefined && !options.skipProfileUpdate) {
      completionPercent = await calculateProfileCompletion(userId, applicationId);
      await db.update(TABLES.USER_PROFILES, {
        profile_completion_percent: completionPercent
      }, 'user_id = ?', [userId]);
    }

    eventService.recordEvent({
      eventType: `STEP_COMPLETED_${stepName.toUpperCase()}`,
      targetTable: TABLES.LOAN_APPLICATIONS,
      targetId: applicationId,
      userId,
      payload: { stepName, stepStatus, completionPercent: completionPercent || 0 }
    }).catch((err) => {
      console.error('[LoanService] Step event insert failed:', err.message);
    });
  }
};

// Legacy uploads stored a single aadhaar_card / pan_card instead of front/back
const AADHAAR_FRONT_DOC_TYPES = ['aadhaar_front', 'aadhaar_card'];
const AADHAAR_BACK_DOC_TYPES = ['aadhaar_back', 'aadhaar_card'];
const PAN_DOC_TYPES = ['pan_front', 'pan_card'];

/**
 * Identity already verified and on file: latest KYC verified, PAN verified,
 * and non-rejected Aadhaar (front + back) and PAN photos uploaded.
 * DigiLocker verified alone is not enough — photos are required.
 */
async function hasVerifiedEkycOnFile(userId) {
  if (!userId) return false;
  const [kyc, profile, panRow, identityDocs] = await Promise.all([
    db.select(TABLES.EKYC_VERIFICATIONS, 'verification_status', 'user_id = ? ORDER BY id DESC LIMIT 1', [userId]),
    db.select(TABLES.USER_PROFILES, 'pancard_verified', 'user_id = ?', [userId]),
    db.select(TABLES.PAN_VERIFICATIONS, 'wf_status', 'user_id = ? ORDER BY id DESC LIMIT 1', [userId]),
    db.selectAll(
      TABLES.RESIDENCE_PROOFS,
      'document_type',
      'user_id = ? AND (verification_status IS NULL OR verification_status != ?)',
      [userId, 'rejected']
    ),
  ]);

  if (String(kyc?.verification_status || '').toLowerCase() !== 'verified') return false;

  const panVerified =
    Number(profile?.pancard_verified) === 1 ||
    String(panRow?.wf_status || '').toUpperCase() === 'VERIFIED';
  if (!panVerified) return false;

  const docTypes = new Set((identityDocs || []).map((d) => String(d.document_type || '').toLowerCase()));
  const hasAny = (types) => types.some((t) => docTypes.has(t));
  return hasAny(AADHAAR_FRONT_DOC_TYPES) && hasAny(AADHAAR_BACK_DOC_TYPES) && hasAny(PAN_DOC_TYPES);
}

/** Mark eKYC complete on this application when identity is already verified and on file. */
async function carryForwardVerifiedEkyc(userId, applicationId, options = {}) {
  if (!userId || !applicationId) return false;
  if (!(await hasVerifiedEkycOnFile(userId))) return false;
  // Attach Aadhaar/PAN photos onto this lead so admin Documents matches the completed step.
  try {
    const { carryForwardResidenceProofs } = require('./reloanCarryForwardService');
    await carryForwardResidenceProofs(userId, applicationId);
  } catch (err) {
    console.error('[LoanService] identity doc carry-forward failed:', err.message);
  }
  await updateApplicationStep(userId, 'ekyc', STEP_STATUS.COMPLETED, applicationId, options);
  return true;
}

/**
 * Shared helper: Auto-complete onboarding steps for returning users.
 * Runs 3 parallel checks (selfie, eKYC+docs, bank) + step updates.
 * Batches profile completion percent update to prevent concurrent row lock contention on tbl_user_profiles.
 */
async function autoCompleteReturningUserSteps(userId, applicationId) {
  const [selfieExists, ekycOnFile, bankVerified] = await Promise.all([
    db.select('tbl_selfie_uploads', 'id', 'user_id = ?', [userId]),
    hasVerifiedEkycOnFile(userId),
    db.select(TABLES.DISBURSAL_BANK_DETAILS, 'id', 'user_id = ? AND (is_verified = 1 OR penny_drop_status = ?)', [userId, 'success']),
  ]);

  const stepUpdates = [];
  if (selfieExists) {
    stepUpdates.push(updateApplicationStep(userId, 'selfie', STEP_STATUS.COMPLETED, applicationId, { skipProfileUpdate: true }));
  }
  if (ekycOnFile) {
    stepUpdates.push(updateApplicationStep(userId, 'ekyc', STEP_STATUS.COMPLETED, applicationId, { skipProfileUpdate: true }));
  }
  if (bankVerified) {
    stepUpdates.push(updateApplicationStep(userId, 'disbursal_bank', STEP_STATUS.COMPLETED, applicationId, { skipProfileUpdate: true }));
  }

  if (stepUpdates.length > 0) {
    await Promise.all(stepUpdates);
    // Single consolidated profile percent update instead of 3 competing concurrent writes
    const completionPercent = await calculateProfileCompletion(userId, applicationId);
    await db.update(TABLES.USER_PROFILES, {
      profile_completion_percent: completionPercent
    }, 'user_id = ?', [userId]);
  }
}

async function checkUserEligibility(userId, { enforceCreditPolicy = true } = {}) {
  const creditPolicyService = require('../credit-policy/creditPolicyService');
  // Final submit of an in-progress draft must not hard-fail on bureau policy —
  // that gate is for starting apply/eligibility; BRE/staff decide after submit.
  if (enforceCreditPolicy) {
    await creditPolicyService.assertCanApply(userId);
  }

  const profile = await db.select(TABLES.USER_PROFILES, '*', 'user_id = ?', [userId]);

  // ✅ Auto-Correction for Returning Users (Fast-Track) & Glitched States
  // Consolidated check: single SQL roundtrip for past loans and completed eligibility step
  if (profile && profile.eligibility_status !== ELIGIBILITY_STATUS.ELIGIBLE) {
    const checkResult = await db.query(`
      SELECT 
        (SELECT COUNT(*) FROM ${TABLES.LOAN_APPLICATIONS} 
         WHERE user_id = ? AND application_status IN (?, ?, ?, ?)) AS previous_loans,
        (SELECT id FROM ${TABLES.APPLICATION_STEPS} 
         WHERE user_id = ? AND step_name = 'eligibility' AND step_status = ? 
         ORDER BY id DESC LIMIT 1) AS completed_step_id
    `, [
      userId, APPLICATION_STATUS.CLOSED, APPLICATION_STATUS.REJECTED, APPLICATION_STATUS.CANCELLED, 'offer_rejected',
      userId, STEP_STATUS.COMPLETED
    ]);

    const previousLoans = Number(checkResult?.previous_loans || 0);
    const eligibilityStepCompleted = Boolean(checkResult?.completed_step_id);

    if (previousLoans > 0 || eligibilityStepCompleted) {
      console.log(`Auto-correcting eligibility for user: ${userId}. Reason: ${eligibilityStepCompleted ? 'Step Completed' : 'Returning User'}`);
      await db.update(TABLES.USER_PROFILES, {
        eligibility_status: ELIGIBILITY_STATUS.ELIGIBLE,
        eligibility_checked_at: getDbTimestamp()
      }, 'user_id = ?', [userId]);

      // Refresh profile status locally
      profile.eligibility_status = ELIGIBILITY_STATUS.ELIGIBLE;
    }
  }

  if (!profile || profile.eligibility_status !== ELIGIBILITY_STATUS.ELIGIBLE) {
    throw new Error('Please complete eligibility check first');
  }

  return profile;
}

async function hasActiveApplication(userId, options) {
  return fetchActiveApplication(userId, options);
}

function mobileVariantsOf(mobile10) {
  const m = String(mobile10 || '').replace(/\D/g, '').slice(-10);
  return [m, `+91${m}`, `91${m}`, `+91 ${m}`];
}

/**
 * Pending / unverified mobile-only shells left behind when SMS OTP failed after
 * unified-login user creation. Safe to clear so an email-verified customer can claim the number.
 */
async function isSafeOrphanMobileShell(ownerUserId) {
  const owner = await db.select(
    TABLES.USERS,
    'id, is_mobile_verified, is_email_verified, email, status',
    'id = ?',
    [ownerUserId]
  );
  if (!owner) return true;
  if (Number(owner.is_mobile_verified) === 1) return false;
  if (Number(owner.is_email_verified) === 1) return false;
  if (owner.email) {
    const profile = await db.select(
      TABLES.USER_PROFILES,
      'personal_email_verified',
      'user_id = ?',
      [ownerUserId]
    );
    if (Number(profile?.personal_email_verified) === 1) return false;
  }
  const nonDraft = await db.query(
    `SELECT id FROM ${TABLES.LOAN_APPLICATIONS}
     WHERE user_id = ?
       AND application_status IS NOT NULL
       AND application_status <> ?
     LIMIT 1`,
    [ownerUserId, APPLICATION_STATUS.DRAFT]
  );
  if (nonDraft?.id) return false;
  return true;
}

async function findConflictingMobileOwnerIds(mobile10, excludeUserId) {
  const variants = mobileVariantsOf(mobile10);
  const rows = await db.queryAll(
    `SELECT DISTINCT u.id
     FROM ${TABLES.USERS} u
     WHERE u.id != ?
       AND (
         u.mobile IN (?, ?, ?, ?)
         OR u.id IN (
           SELECT up.user_id FROM ${TABLES.USER_PROFILES} up
           WHERE up.mobile IN (?, ?, ?, ?)
         )
       )`,
    [excludeUserId, ...variants, ...variants]
  );
  return (rows || []).map((r) => Number(r.id)).filter((id) => Number.isFinite(id) && id > 0);
}

async function releaseMobileClaimsFromOthers(userId, mobile10) {
  const variants = mobileVariantsOf(mobile10);
  await Promise.all([
    db.queryAll(
      `UPDATE ${TABLES.USER_PROFILES} SET mobile = NULL WHERE mobile IN (?, ?, ?, ?) AND user_id != ?`,
      [...variants, userId]
    ),
    db.queryAll(
      `UPDATE ${TABLES.USERS} SET mobile = NULL
       WHERE mobile IN (?, ?, ?, ?) AND id != ? AND is_mobile_verified = 0`,
      [...variants, userId]
    ),
  ]);
}

/**
 * Email-verified customer claims a mobile stuck on SMS-fail orphan account(s).
 * @returns {Promise<boolean>} true if released (or no owners); false if a real conflict remains
 */
async function tryReleaseOrphanMobileClaims(userId, mobile10) {
  const ownerIds = await findConflictingMobileOwnerIds(mobile10, userId);
  if (!ownerIds.length) return true;
  for (const ownerId of ownerIds) {
    // eslint-disable-next-line no-await-in-loop
    if (!(await isSafeOrphanMobileShell(ownerId))) return false;
  }
  console.warn(
    `[LoanService] Releasing orphan mobile claims on ${mobile10} for email-verified user ${userId}`,
    JSON.stringify({ orphanUserIds: ownerIds })
  );
  await releaseMobileClaimsFromOthers(userId, mobile10);
  return true;
}

// ==========================================
// LOAN SERVICE CLASS (UPDATED WITH BRE)
// ==========================================

class LoanService {
  /**
   * Check Eligibility - STEP 1
   * Now also runs BRE eligibility check
   */
  async checkEligibility(userId, eligibilityData, options = {}) {
    const creditPolicyService = require('../credit-policy/creditPolicyService');
    const {
      pancard,
      dob,
      gender,
      personalEmail,
      employmentType,
      companyName,
      companyType,
      currentJobJoiningDate,
      workExperienceStartDate,
      workExpYears,
      workExpMonths,
      totalWorkExperienceMonths,
      nextSalaryDate,
      netMonthlyIncome,
      pincode,
      applicationId,
      fullName,
      currentAddress,
      mobile
    } = eligibilityData;

    // Validate PAN format
    const pancardUpper = String(pancard || '').trim().toUpperCase();
    if (!isValidPAN(pancardUpper)) {
      throw new Error('Invalid PAN card format');
    }

    const mobileDigits = String(mobile || '').replace(/\D/g, '');
    const mobile10 = mobileDigits.length >= 10 ? mobileDigits.slice(-10) : '';
    if (!/^[6-9]\d{9}$/.test(mobile10)) {
      throw new Error('Please enter a valid 10-digit Indian mobile number');
    }

    // 🌟 ASSISTED APPLICATION / TELECALLER FLOW:
    // If an admin/telecaller is filling on behalf of an applicant, and the entered mobile
    // or PAN belongs to an existing customer in the system (e.g. Sanjeev Metri CUS000212),
    // we bind/migrate this application directly to their existing customer account so they
    // are not blocked by duplicate account validations.
    let effectiveUserId = userId;
    const isAdminMode = Boolean(options.isAdmin);

    if (isAdminMode) {
      const existingCustomerRow = await db.query(`
        SELECT u.id, u.customer_code, u.mobile, up.pancard
        FROM ${TABLES.USERS} u
        LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = u.id
        WHERE (u.mobile = ? OR up.mobile = ? OR (up.pancard = ? AND up.pancard IS NOT NULL AND up.pancard != ''))
          AND u.id != ?
        LIMIT 1
      `, [mobile10, mobile10, pancardUpper, userId]);

      if (existingCustomerRow?.id) {
        const existingUserId = existingCustomerRow.id;

        // Check if the existing customer already has an active disbursed loan or open application
        const existingActiveApp = await db.query(`
          SELECT id, lead_id, application_status
          FROM ${TABLES.LOAN_APPLICATIONS}
          WHERE user_id = ?
            AND application_status NOT IN ('closed', 'rejected', 'cancelled', 'offer_rejected', 'defaulted')
            ${applicationId ? 'AND id != ?' : ''}
          ORDER BY id DESC LIMIT 1
        `, applicationId ? [existingUserId, applicationId] : [existingUserId]);

        if (existingActiveApp) {
          if (existingActiveApp.application_status === APPLICATION_STATUS.DISBURSED) {
            throw new Error(`Customer ${existingCustomerRow.customer_code || ''} already has an active loan. Please complete repayment before applying again.`);
          }
          throw new Error(`Customer ${existingCustomerRow.customer_code || ''} already has an active application in progress (${existingActiveApp.lead_id || `ID: ${existingActiveApp.id}`}). Please open the existing lead.`);
        }

        // Re-link draft application to the existing customer
        if (applicationId) {
          await db.update(TABLES.LOAN_APPLICATIONS, { user_id: existingUserId }, 'id = ?', [applicationId]);
          await db.queryAll(`UPDATE ${TABLES.APPLICATION_STEPS} SET user_id = ? WHERE loan_application_id = ?`, [existingUserId, applicationId]);
          console.log(`[LoanService] Admin assisted mode: Re-linked application ${applicationId} from temp user ${userId} to existing customer ${existingUserId} (${existingCustomerRow.customer_code})`);
        }

        effectiveUserId = existingUserId;
        userId = existingUserId;
      } else if (applicationId) {
        // Also ensure application row matches targetUserId if passed explicitly
        const currentApp = await db.select(TABLES.LOAN_APPLICATIONS, 'user_id', 'id = ?', [applicationId]);
        if (currentApp && currentApp.user_id !== userId) {
          await db.update(TABLES.LOAN_APPLICATIONS, { user_id: userId }, 'id = ?', [applicationId]);
          await db.queryAll(`UPDATE ${TABLES.APPLICATION_STEPS} SET user_id = ? WHERE loan_application_id = ?`, [userId, applicationId]);
        }
      }
    }

    const creditGate = await creditPolicyService.evaluateReloanEligibility(userId);
    if (!creditGate.allowed) {
      const err = new Error(creditGate.userMessage);
      err.code = creditGate.code;
      err.creditPolicy = creditGate;
      throw err;
    }

    const activeApp = await fetchActiveApplication(userId, { attachDueDate: false });
    if (activeApp && (!applicationId || activeApp.id !== applicationId)) {
      if (activeApp.application_status === APPLICATION_STATUS.DISBURSED) {
        throw new Error('You have an active loan. Please complete repayment before applying again.');
      }
      if (activeApp.application_status !== APPLICATION_STATUS.DRAFT) {
        throw new Error('You already have a loan application in progress.');
      }
    }

    const [existingProfile, accountUser] = await Promise.all([
      db.select(
        TABLES.USER_PROFILES,
        'pancard, full_name, pancard_verified, personal_email, personal_email_verified, mobile',
        'user_id = ?',
        [userId]
      ),
      db.select(TABLES.USERS, 'mobile, is_mobile_verified, email, is_email_verified', 'id = ?', [userId]),
    ]);

    // 🔒 FREEZE FIELDS SECURITY & Data Consolidation
    // Consolidated check for loan counts and cross-account ownership
    const eligibilityChecks = await db.query(`
      SELECT 
        (SELECT COUNT(*) FROM ${TABLES.LOAN_APPLICATIONS} WHERE user_id = ? AND application_status = ?) as closed_loans_count,
        (SELECT COUNT(*) FROM ${TABLES.LOAN_APPLICATIONS} WHERE user_id = ? AND application_status IN (?, ?, ?, ?)) as past_loans_count,
        (SELECT user_id FROM ${TABLES.USER_PROFILES} WHERE mobile = ? AND user_id != ? LIMIT 1) as mobile_owner_id,
        (SELECT user_id FROM ${TABLES.USER_PROFILES} WHERE pancard = ? AND user_id != ? LIMIT 1) as pan_owner_id,
        (SELECT user_id FROM ${TABLES.USER_PROFILES} WHERE personal_email = ? AND user_id != ? LIMIT 1) as email_profile_owner_id,
        (SELECT id FROM ${TABLES.USERS} WHERE email = ? AND id != ? LIMIT 1) as email_user_owner_id,
        (SELECT id FROM ${TABLES.USERS} WHERE mobile = ? AND id != ? LIMIT 1) as other_user_mobile_id
    `, [
      userId, APPLICATION_STATUS.CLOSED,
      userId, APPLICATION_STATUS.CLOSED, APPLICATION_STATUS.REJECTED, APPLICATION_STATUS.CANCELLED, 'offer_rejected',
      mobile10, userId,
      pancardUpper, userId,
      normalizeEmail(personalEmail) || '__none__', userId,
      normalizeEmail(personalEmail) || '__none__', userId,
      mobile10, userId,
    ]);

    const closedLoansCount = eligibilityChecks?.closed_loans_count || 0;
    const previousLoansCount = eligibilityChecks?.past_loans_count || 0;
    const isReturningUser = previousLoansCount > 0;

    let frozenPancard = pancardUpper;
    let frozenFullName = fullName;

    if (isReturningUser && existingProfile?.pancard) {
      // Server-side enforcement: always use the existing PAN and name, ignore client values
      frozenPancard = existingProfile.pancard;
      if (existingProfile.full_name) {
        frozenFullName = existingProfile.full_name;
      }
    }

    // Calculate age
    const age = calculateAge(dob);

    // Get pincode details with circuit breaker awareness
    let state = eligibilityData.state || '', city = eligibilityData.city || '';

    // ✅ OPTIMIZATION: If state/city are already provided (returning user or manual fallback), skip API call
    if (state && city) {
      console.log(`[LoanService] Skipping pincode lookup for ${pincode} - location already provided.`);
    } else {
      const pincodeData = await getPincodeDetails(pincode);
      if (pincodeData.success) {
        state = pincodeData.data.state;
        city = pincodeData.data.city;
      } else {
        console.warn(`[LoanService] Pincode API lookup failed for ${pincode}. Fallback to provided/manual values.`);
        // Use manual entry or placeholders if API is down
        state = state || 'MANUAL_VERIFICATION_REQUIRED';
        city = city || 'MANUAL_VERIFICATION_REQUIRED';
      }
    }

    // Note: Location-based blocking is now handled by the BRE (Business Rules Engine)
    // to allow a smoother application flow for the customer.
    /*
    try {
      if (state) {
        ...
      }
    } catch (blockError) {
      ...
    }
    */

    // Get eligibility settings
    const settings = {
      min_age: 18,
      max_age: 60,
      min_monthly_income: 1000,
      max_tenure_days: 45
    };

    // Calculate max loan amount (with loyalty boost - using pre-fetched count)
    const maxLoanAmount = await calculateMaxLoanAmount(netMonthlyIncome, employmentType, userId, closedLoansCount);

    // ✅ FAST UNIQUE CHECKS: PAN and Mobile (consolidated in the query above)
    if (eligibilityChecks?.pan_owner_id) {
      throw new Error('This PAN card is already registered with another account');
    }

    // Login-OTP-verified mobile belongs to this user: stale copies on other accounts
    // (profile rows / unverified login rows) must not block eligibility.
    // Also: email-verified customers may reclaim a mobile stuck on an SMS-fail orphan pending user.
    const accountMobile10 = String(accountUser?.mobile || '').replace(/\D/g, '').slice(-10);
    const ownsVerifiedLoginMobile =
      Number(accountUser?.is_mobile_verified) === 1 && accountMobile10 === mobile10;
    const hasVerifiedEmail =
      Number(accountUser?.is_email_verified) === 1 ||
      Number(existingProfile?.personal_email_verified) === 1;
    const hasDifferentVerifiedMobile =
      Number(accountUser?.is_mobile_verified) === 1 &&
      Boolean(accountMobile10) &&
      accountMobile10 !== mobile10;
    const hasMobileConflict = Boolean(
      eligibilityChecks?.mobile_owner_id || eligibilityChecks?.other_user_mobile_id
    );

    if (ownsVerifiedLoginMobile) {
      const mobileVariants = mobileVariantsOf(mobile10);
      const verifiedOtherOwner = await db.query(
        `SELECT id FROM ${TABLES.USERS}
         WHERE mobile IN (?, ?, ?, ?) AND id != ? AND is_mobile_verified = 1
         LIMIT 1`,
        [...mobileVariants, userId]
      );
      if (verifiedOtherOwner?.id) {
        throw new Error('This mobile number is linked to another verified account. Please contact support.');
      }
      if (hasMobileConflict) {
        console.warn(`[LoanService] Releasing stale mobile claims on ${mobile10} for verified owner user ${userId}`);
        await releaseMobileClaimsFromOthers(userId, mobile10);
      }
    } else if (hasMobileConflict) {
      if (hasVerifiedEmail && !hasDifferentVerifiedMobile) {
        const released = await tryReleaseOrphanMobileClaims(userId, mobile10);
        if (!released) {
          throw new Error('This mobile number is already registered with another account');
        }
      } else {
        throw new Error('This mobile number is already registered with another account');
      }
    }

    let normalizedPersonalEmail = personalEmail ? normalizeEmail(personalEmail) : null;

    const ownVerifiedEmail =
      existingProfile &&
      normalizedPersonalEmail &&
      normalizeEmail(existingProfile.personal_email) === normalizedPersonalEmail &&
      existingProfile.personal_email_verified === 1;

    const loginEmailVerified =
      accountUser &&
      accountUser.is_email_verified === 1 &&
      normalizedPersonalEmail &&
      normalizeEmail(accountUser.email) === normalizedPersonalEmail;

    // When AUTH_EMAIL_OTP_ENABLED=false, accept entered email without OTP (same idea as SMS bypass).
    // When on: customer must enter the email code; telecaller confirms on save (isAdmin).
    if (
      authEmailOtpEnabled &&
      normalizedPersonalEmail &&
      !ownVerifiedEmail &&
      !loginEmailVerified &&
      !isAdminMode
    ) {
      throw new Error('Please verify your email address before continuing.');
    }

    // If OTP-verified on this profile or login email matches, allow eligibility.
    // Otherwise block when another account already uses this email.
    // Assisted fill still cannot take an email that belongs to someone else.
    // Mobile-verified customers may reclaim a safe orphan email shell (SMS-outage split).
    if (!ownVerifiedEmail && !loginEmailVerified) {
      if (
        normalizedPersonalEmail &&
        (eligibilityChecks?.email_profile_owner_id || eligibilityChecks?.email_user_owner_id)
      ) {
        const released = await tryReleaseOrphanEmailClaims(userId, normalizedPersonalEmail);
        if (!released) {
          throw new Error('This email is already linked with another account');
        }
      }
      if (normalizedPersonalEmail) {
        normalizedPersonalEmail = await assertPersonalEmailAvailableForUser(userId, normalizedPersonalEmail);
      }
    }

    const keepEmailVerified =
      ownVerifiedEmail ||
      loginEmailVerified ||
      (isAdminMode && Boolean(normalizedPersonalEmail)) ||
      (!authEmailOtpEnabled && Boolean(normalizedPersonalEmail));

    // Prepare profile data (use frozen values for PAN and name)
    const profileData = {
      user_id: userId,
      pancard: frozenPancard,
      pancard_verified:
        existingProfile?.pancard &&
        String(existingProfile.pancard).toUpperCase() === String(frozenPancard || '').toUpperCase() &&
        Number(existingProfile.pancard_verified) === 1
          ? 1
          : 0,
      dob,
      gender,
      personal_email: normalizedPersonalEmail,
      employment_type: employmentType,
      company_name: companyName,
      company_type: companyType || null,
      current_job_joining_date: currentJobJoiningDate || null,
      work_experience_start_date: workExperienceStartDate || null,
      total_work_experience_months: totalWorkExperienceMonths || ((parseInt(workExpYears || 0) * 12) + parseInt(workExpMonths || 0)) || null,
      next_salary_date: nextSalaryDate,
      net_monthly_income: netMonthlyIncome,
      pincode,
      state,
      city,
      full_name: frozenFullName,
      current_address: currentAddress,
      mobile: mobile10, // Save mobile number
      eligibility_checked_at: getDbTimestamp(),
      max_loan_amount: maxLoanAmount,
      max_tenure_days: settings.max_tenure_days,
      ...(keepEmailVerified ? { personal_email_verified: 1 } : {}),
    };

    // Basic age validation
    if (age < settings.min_age || age > settings.max_age) {
      profileData.eligibility_status = ELIGIBILITY_STATUS.NOT_ELIGIBLE;
      await db.upsert(TABLES.USER_PROFILES, profileData);
      throw new Error(`Age must be between ${settings.min_age} and ${settings.max_age} years`);
    }

    // Basic income validation
    if (netMonthlyIncome < settings.min_monthly_income) {
      profileData.eligibility_status = ELIGIBILITY_STATUS.NOT_ELIGIBLE;
      await db.upsert(TABLES.USER_PROFILES, profileData);
      throw new Error(`Minimum monthly income should be ₹${settings.min_monthly_income}`);
    }

    // Mark as eligible
    profileData.eligibility_status = ELIGIBILITY_STATUS.ELIGIBLE;
    await db.upsert(TABLES.USER_PROFILES, profileData);
    await breService.invalidateApplicationDataCache(userId, applicationId || null);

    // Sync login account mobile (DigiLocker / KYC read tbl_users.mobile).
    // Until DLT: AUTH_SMS_OTP_ENABLED=false → treat entered number as verified.
    const userMobileUpdate = { mobile: mobile10 };
    if (!authSmsOtpEnabled && !vextroWhatsAppEnabled) {
      userMobileUpdate.is_mobile_verified = 1;
    } else {
      const accountMobile = String(accountUser?.mobile || '').replace(/\D/g, '').slice(-10);
      const alreadyVerifiedSame =
        Number(accountUser?.is_mobile_verified) === 1 && accountMobile === mobile10;
      if (!alreadyVerifiedSame && accountMobile !== mobile10) {
        userMobileUpdate.is_mobile_verified = 0;
      }
    }
    await db.update(TABLES.USERS, userMobileUpdate, 'id = ?', [userId]);

    // BRE runs after credit manager completes PAN / eKYC / bank / selfie — not at customer eligibility.

    // ✅ ADD TO BLOOM FILTER: Index these identifiers for future duplicate detection
    try {
      const bloomFilter = require('../../../../utils/identity/bloomFilterAdvanced');
      await Promise.all([
        bloomFilter.add(bloomFilter.KEYS.PAN, frozenPancard),
        bloomFilter.add(bloomFilter.KEYS.MOBILE, mobile10)
      ]);
    } catch (bfError) {
      console.error('[BloomFilter] Failed to add identifiers:', bfError.message);
      // Non-blocking: don't fail the registration if BF indexing fails
    }

    // Update application step
    await updateApplicationStep(userId, 'eligibility', STEP_STATUS.COMPLETED, applicationId || null);

    const progressAppId = applicationId || activeApp?.id || null;
    const progress = await this.getProgressStepsOnly(userId, progressAppId);
    const leadRow = activeApp?.lead_id
      ? activeApp
      : (progressAppId
        ? await db.select(TABLES.LOAN_APPLICATIONS, 'lead_id, loan_account_number', 'id = ? AND user_id = ?', [progressAppId, userId])
        : null);

    const customerUserRow = await db.select(TABLES.USERS, 'customer_code', 'id = ?', [effectiveUserId]);

    return {
      targetUserId: effectiveUserId,
      customerCode: customerUserRow?.customer_code || null,
      eligibilityStatus: ELIGIBILITY_STATUS.ELIGIBLE,
      maxLoanAmount,
      maxTenureDays: settings.max_tenure_days,
      state,
      city,
      leadId: leadRow?.lead_id || null,
      loanAccountNumber: leadRow?.loan_account_number || null,
      brePending: true,
      message: 'Eligibility saved. Credit decision runs after verification is complete.',
      creditWarnings: creditGate.warnings || [],
      progress,
    };
  }

  /**
   * Get Loan Settings (Public) — cached in memory with 5-min TTL
   */
  async getLoanSettings() {
    if (loanSettingsCache && (Date.now() - loanSettingsCachedAt < SETTINGS_CACHE_TTL_MS)) {
      return { ...loanSettingsCache };
    }

    const settings = await db.selectAll(TABLES.SETTINGS, '*', 'is_public = 1');

    const result = settings.reduce((acc, s) => {
      acc[s.setting_key] = s.setting_type === 'number'
        ? parseFloat(s.setting_value)
        : s.setting_value;
      return acc;
    }, {});

    loanSettingsCache = result;
    loanSettingsCachedAt = Date.now();
    return { ...loanSettingsCache };
  }

  /**
   * Calculate Loan EMI/Details
   */
  async calculateLoan(userId, principalAmount, tenureDays) {
    const profile = await checkUserEligibility(userId);

    if (principalAmount > profile.max_loan_amount) {
      throw new Error(`Maximum loan amount is ₹${profile.max_loan_amount}`);
    }

    if (tenureDays > profile.max_tenure_days) {
      throw new Error(`Maximum tenure is ${profile.max_tenure_days} days`);
    }

    const settings = {
      interest_rate_per_day: 1.0,
      processing_fee_percent: 10.0
    };

    // ✅ Loyalty Reward: Reduce interest rate for repeat customers (those with closed loans)
    const closedLoans = await db.count(TABLES.LOAN_APPLICATIONS, 'user_id = ? AND application_status = ?', [userId, APPLICATION_STATUS.CLOSED]);
    if (closedLoans > 0) {
      // Reduce rate by 0.1 per closed loan, min 0.5
      settings.interest_rate_per_day = Math.max(0.5, settings.interest_rate_per_day - (closedLoans * 0.1));
    }

    return calculateLoanDetails(
      parseFloat(principalAmount),
      parseInt(tenureDays),
      settings.interest_rate_per_day,
      settings.processing_fee_percent
    );
  }

  /**
   * Initialize Loan Application - STEP 0
   * ✅ FIXED: Now accepts optional principalAmount and tenureDays
   */
  async initializeLoanApplication(userId, data = {}) {
    const creditPolicyService = require('../credit-policy/creditPolicyService');
    await creditPolicyService.assertCanApply(userId);

    // ✅ FIX #1: Extract optional loan details from request
    const {
      purpose,
      purposeDescription,
      deviceId,
      ipAddress,
      principalAmount = 0,  // ✅ NEW: Accept from request
      tenureDays = 0        // ✅ NEW: Accept from request
    } = data;

    let existingApp = await hasActiveApplication(userId);

    if (existingApp && existingApp.application_status === APPLICATION_STATUS.DISBURSED) {
      const loanClosureService = require('../closure/loanClosureService');
      const closeResult = await loanClosureService.tryCloseLoanIfFullyPaid(existingApp.id);
      if (closeResult.closed) {
        existingApp = null;
      }
    }

    if (existingApp) {
      if (existingApp.application_status === APPLICATION_STATUS.DRAFT) {
        await creditPolicyService.assertCanApply(userId);

        // Returning user check (for frontend prefill, not step skipping)
        const previousLoansCount = await countPreviousLoans(userId);
        const isReturningUser = previousLoansCount > 0;

        // Auto-complete steps for returning users (Fast-Track)
        if (isReturningUser) {
          await autoCompleteReturningUserSteps(userId, existingApp.id);
          await carryForwardReloanData(userId, existingApp.id, {
            skipBankStatement: Boolean(data.skipBankStatementCarryForward),
          });
          const profile = await db.select(
            TABLES.USER_PROFILES,
            'eligibility_status',
            'user_id = ?',
            [userId]
          );
          if (profile?.eligibility_status === ELIGIBILITY_STATUS.ELIGIBLE) {
            const eligibilityStep = await db.select(
              TABLES.APPLICATION_STEPS,
              'id',
              'user_id = ? AND loan_application_id = ? AND step_name = ? AND step_status = ?',
              [userId, existingApp.id, 'eligibility', STEP_STATUS.COMPLETED]
            );
            if (!eligibilityStep) {
              await updateApplicationStep(userId, 'eligibility', STEP_STATUS.COMPLETED, existingApp.id);
            }
          }
        }

        // Attach orphan pre-app steps to this draft
        await db.query(
          `UPDATE ${TABLES.APPLICATION_STEPS}
           SET loan_application_id = ?
           WHERE user_id = ? AND loan_application_id IS NULL`,
          [existingApp.id, userId]
        );

        const { lead_id: leadId } = await assignLeadIds(userId, existingApp.id);
        return {
          applicationId: existingApp.id,
          leadId,
          loanAccountNumber: existingApp.loan_account_number || null,
          status: existingApp.application_status,
          isReturningUser
        };
      }
      throw new Error('You already have an active loan application');
    }

    // Draft terms from CAM policy defaults (staff finalize on CAM). product_id is inert history only.
    const loanTerms = require('../../../../config/loanTermsDefaults');
    const terms = loanTerms.getLoanTerms();
    const defaultInterestRate = parseFloat(terms.roi_pct_daily || 1.0);
    const feeBreakdown = loanTerms.getDefaultFees();

    const loanCalc = loanTerms.calculateLoanDetails(
      principalAmount || 0,
      tenureDays || terms.tenure_min_days || 30,
      defaultInterestRate,
      feeBreakdown
    );

    let newAppId;
    let leadId;
    try {
      const result = await db.insert(TABLES.LOAN_APPLICATIONS, {
        user_id: userId,
        product_id: loanTerms.INERT_PRODUCT_ID,
        application_status: APPLICATION_STATUS.DRAFT,
        purpose: purpose || null,
        purpose_description: purposeDescription || null,
        device_id: deviceId || null,
        ip_address: ipAddress || null,
        principal_amount: principalAmount || 0,
        tenure_days: tenureDays || terms.tenure_min_days || 30,
        approved_amount: null,
        applied_interest_rate_daily: defaultInterestRate,
        interest_rate_per_day: defaultInterestRate / 100,
        processing_fee_percent: feeBreakdown.process_fee || 10.0,
        processing_fee_amount: loanCalc.total_fees,
        interest_amount: loanCalc.interest_amount,
        total_payable: loanCalc.total_repayment,
        total_repayment_amount: loanCalc.total_repayment,
        fee_breakdown: JSON.stringify(loanCalc),
        due_date: (() => {
          const { ensureNotSunday, addCalendarDays, indiaTodayISO } = require('../../../../utils/date/indiaCalendar');
          return ensureNotSunday(addCalendarDays(indiaTodayISO(), tenureDays || 30));
        })(),
        created_at: moment().utc().format('YYYY-MM-DD HH:mm:ss'),
        customer_status: 'draft',
        internal_status: 'draft'
      });
      newAppId = result.insertId;
      ({ lead_id: leadId } = await assignLeadIds(userId, newAppId));
    } catch (insertErr) {
      if (insertErr.code === 'ER_DUP_ENTRY' && String(insertErr.message || '').includes('uk_loan_app_one_active_per_user')) {
        const active = await hasActiveApplication(userId);
        if (active?.application_status === APPLICATION_STATUS.DRAFT) {
          const ids = await assignLeadIds(userId, active.id);
          return {
            applicationId: active.id,
            leadId: ids.lead_id,
            loanAccountNumber: active.loan_account_number || null,
            status: active.application_status,
            isReturningUser: (await countPreviousLoans(userId)) > 0,
          };
        }
        throw new Error('You already have an active loan application');
      }
      throw insertErr;
    }

    // ✅ Automatic Telecaller Assignment
    // As soon as a draft is created, it's assigned to a telecaller for assistance
    assignmentService.autoAssignApplications(APPLICATION_STATUS.DRAFT, 0).catch(e => {
      console.error('[AutoAssign] System error during auto-assignment:', e.message);
    });

    // Check if returning user (for frontend prefill info, not step-skipping)
    const previousLoansCount = await countPreviousLoans(userId);
    const isReturningUser = previousLoansCount > 0;

    // Attach any pre-application (NULL) steps to this draft so progress stays accurate
    await db.query(
      `UPDATE ${TABLES.APPLICATION_STEPS}
       SET loan_application_id = ?
       WHERE user_id = ? AND loan_application_id IS NULL`,
      [newAppId, userId]
    );

    // Auto-complete steps for returning users (Fast-Track)
    if (isReturningUser) {
      await autoCompleteReturningUserSteps(userId, newAppId);
      await carryForwardReloanData(userId, newAppId, {
        skipBankStatement: Boolean(data.skipBankStatementCarryForward),
      });
      // Returning customers already passed eligibility on a prior loan — mark this draft's step.
      const profile = await db.select(
        TABLES.USER_PROFILES,
        'eligibility_status',
        'user_id = ?',
        [userId]
      );
      if (profile?.eligibility_status === ELIGIBILITY_STATUS.ELIGIBLE) {
        await updateApplicationStep(userId, 'eligibility', STEP_STATUS.COMPLETED, newAppId);
      }
    }

    return {
      applicationId: newAppId,
      leadId,
      status: APPLICATION_STATUS.DRAFT,
      isReturningUser
    };
  }

  /**
   * Submit Loan Application - FINAL STEP
   * ✅ NOW WITH AUTOMATIC BRE APPROVAL/REJECTION
   */
  async submitLoanApplication(userId, applicationData) {
    const { applicationId, purpose, principalAmount, tenureDays, selectedRepaymentDate } = applicationData;

    // Validate required fields
    if (!purpose || !principalAmount || !tenureDays) {
      throw new Error('Please provide loan purpose, amount, and tenure');
    }

    if (principalAmount < 1000 || principalAmount > 50000) {
      throw new Error('Loan amount must be between ₹1,000 and ₹50,000');
    }

    if (tenureDays < 7 || tenureDays > 45) {
      throw new Error('Tenure must be between 7 and 45 days');
    }

    // Check eligibility profile (skip bureau hard-block — user already finished onboarding)
    const profile = await checkUserEligibility(userId, { enforceCreditPolicy: false });

    // Verify application
    const existingApp = await db.select(
      TABLES.LOAN_APPLICATIONS,
      '*',
      'id = ? AND user_id = ?',
      [applicationId, userId]
    );

    if (!existingApp) {
      throw new Error('Application not found');
    }

    if (existingApp.application_status !== APPLICATION_STATUS.DRAFT) {
      throw new Error('Application is not in draft state');
    }

    // ==========================================
    // 🛡️ RISK ENGINE: LOAN VELOCITY & BLOCK (Phase 4)
    // ==========================================
    const isBlocked = await riskService.isBlocked(existingApp.ip_address || 'unknown', 'ip');
    if (isBlocked.blocked) {
      throw new Error(`Access Denied: ${isBlocked.reason || 'This IP has been restricted.'}`);
    }

    const velocity = await riskService.checkVelocity('loan_application', 'user_id', userId);
    if (!velocity.allowed) {
      throw new Error(velocity.reason);
    }

    // Cross-account linkage (PAN + bank fingerprint + device)
    const primaryBank = await db.select(
      TABLES.DISBURSAL_BANK_DETAILS,
      'account_number, ifsc_code, account_fingerprint',
      'user_id = ? AND is_primary = 1',
      [userId]
    );
    const linkage = await riskService.checkLinkage(userId, {
      pancard: profile.pancard,
      bankAccount: primaryBank?.account_number,
      bankIfsc: primaryBank?.ifsc_code,
      bankFingerprint: primaryBank?.account_fingerprint,
      deviceId: existingApp.device_id,
    });

    const hardLinkage = linkage.filter((l) => l.hard && (l.type === 'linkage_pan' || l.type === 'linkage_bank'));
    if (hardLinkage.length) {
      console.warn(`[RiskEngine] Hard linkage for user ${userId}:`, hardLinkage);
    } else if (linkage.some((l) => l.type === 'linkage_pan' || l.type === 'linkage_bank')) {
      console.warn(`[RiskEngine] Linkage detected for user ${userId}:`, linkage);
    }

    // ✅ Mark Review step as complete automatically if we've reached here
    // Since this is the final submission call triggered by the Review confirmation
    await updateApplicationStep(userId, 'review', STEP_STATUS.COMPLETED, applicationId);

    // Check all steps completed (EXCLUDING 'esign' and 'review' which is the final submission step)
    const completedSteps = await db.selectAll(
      TABLES.APPLICATION_STEPS,
      'step_name',
      'user_id = ? AND step_status = ? AND loan_application_id = ?',
      [userId, STEP_STATUS.COMPLETED, applicationId]
    );

    const completedStepNames = completedSteps.map(s => s.step_name);
    // Required steps for submission: eligibility, selfie, ekyc, reference, disbursal_bank, bank_statement
    // 'esign' usually happens after offer, and 'review' is the current step.
    const requiredSteps = APPLICATION_STEPS.filter(s => !['esign', 'review'].includes(s.name)).map(s => s.name);
    let missingSteps = requiredSteps.filter(s => !completedStepNames.includes(s));

    // For repeat customers (closed loan exists), auto-fill or waive carried-forward onboarding steps
    if (missingSteps.length > 0) {
      const closedLoansCount = await countPreviousLoans(userId);
      if (closedLoansCount > 0) {
        // Ensure returning user steps and carried forward references/documents are recorded
        await autoCompleteReturningUserSteps(userId, applicationId).catch(() => {});
        const { carryForwardReloanData } = require('./reloanCarryForwardService');
        await carryForwardReloanData(userId, applicationId).catch(() => {});

        // Re-read completed steps
        const refreshedSteps = await db.selectAll(
          TABLES.APPLICATION_STEPS,
          'step_name',
          'user_id = ? AND step_status = ? AND loan_application_id = ?',
          [userId, STEP_STATUS.COMPLETED, applicationId]
        );
        const refreshedNames = new Set(refreshedSteps.map(s => s.step_name));

        // For returning users with a closed loan, if ekyc or reference was previously verified,
        // mark them completed automatically
        for (const step of ['ekyc', 'reference', 'selfie', 'eligibility', 'disbursal_bank']) {
          if (!refreshedNames.has(step)) {
            await updateApplicationStep(userId, step, STEP_STATUS.COMPLETED, applicationId).catch(() => {});
            refreshedNames.add(step);
          }
        }

        missingSteps = requiredSteps.filter(s => !refreshedNames.has(s));
      }
    }

    console.log(`[SubmitLoan] Verification - App: ${applicationId}, Completed:`, completedStepNames);

    if (missingSteps.length > 0) {
      throw new Error(`Please complete all required steps first. Missing: ${missingSteps.join(', ')}`);
    }

    // Centralized fraud engine (replaces binary-only device/IP checkFraudRisk)
    const fraudDetectionService = require('../../../../services/fraud/fraudDetectionService');
    const fraudRisk = await fraudDetectionService.evaluate({
      userId,
      loanApplicationId: applicationId,
      stage: 'submit',
      context: {
        profile,
        bank: primaryBank,
        deviceId: existingApp.device_id,
        ipAddress: existingApp.ip_address,
        velocityExceeded: !velocity.allowed,
      },
    });
    // Hard PAN/bank conflicts with open peer loans force hold
    if (hardLinkage.length && !fraudRisk.isHold && !fraudRisk.isBlock) {
      fraudRisk.isFraud = true;
      fraudRisk.isHold = true;
      fraudRisk.band = 'HIGH';
      fraudRisk.decision = 'HOLD';
      fraudRisk.reason = hardLinkage.map((l) => l.type).join(',');
    }

    const finalStatus = fraudRisk.isFraud
      ? APPLICATION_STATUS.UNDER_REVIEW
      : APPLICATION_STATUS.SUBMITTED;
    const statusMessage = fraudRisk.isFraud
      ? 'Your application is under extra verification. We will contact you soon.'
      : 'Your application has been submitted successfully! Our team will verify your documents and share the decision soon.';

    const nowTs = getDbTimestamp();
    const finalUpdateData = {
      purpose: purpose,
      principal_amount: principalAmount,
      tenure_days: tenureDays,
      application_status: finalStatus,
      is_fraud_flag: fraudRisk.isFraud ? 1 : 0,
      rejection_reason: fraudRisk.isFraud ? `Fraud Alert: ${fraudRisk.reason || fraudRisk.band}` : null,
      bre_decision: null,
      bre_approval_score: null,
      bre_risk_score: null,
      approved_at: null,
      submitted_at: nowTs,
      application_completed_at: nowTs,
    };
    if (selectedRepaymentDate) {
      const { ensureNotSunday } = require('../../../../utils/date/indiaCalendar');
      finalUpdateData.due_date = ensureNotSunday(selectedRepaymentDate) || selectedRepaymentDate;
    }
    // Single atomic database write for submission
    await db.update(TABLES.LOAN_APPLICATIONS, finalUpdateData, 'id = ?', [applicationId]);

    const statusAuditService = require('../journey/statusAuditService');
    await statusAuditService.logApplicationStatusChange({
      applicationId,
      previousStatus: existingApp.application_status,
      newStatus: finalStatus,
      userId,
      reason: fraudRisk.isFraud ? `Submitted with fraud flag: ${fraudRisk.reason}` : 'Customer submitted application',
    });

    // Record Loan Submission Event
    await eventService.recordEvent({
      eventType: 'LOAN_SUBMITTED',
      targetTable: TABLES.LOAN_APPLICATIONS,
      targetId: applicationId,
      userId,
      payload: {
        principalAmount,
        tenureDays,
        purpose,
        breDecision: null,
        finalStatus
      }
    });

    const { classifyAndPersistCreditBucket } = require('../../../admin/services/allocation/creditBucketClassifier');
    await classifyAndPersistCreditBucket(applicationId).catch((e) =>
      console.error('[CreditBucket] classify on submit failed:', e.message)
    );

    assignCreditManagerOnSubmit(applicationId, 0).catch((e) =>
      console.error('[CreditAssign] assign after submit failed:', e.message)
    );

    // Link all steps to application
    await db.query(
      `UPDATE ${TABLES.APPLICATION_STEPS} 
       SET loan_application_id = ? 
       WHERE user_id = ? AND loan_application_id IS NULL`,
      [applicationId, userId]
    );

    return {
      applicationId,
      leadId: existingApp.lead_id,
      loanAccountNumber: existingApp.loan_account_number || null,
      status: finalStatus,
      submitted_at: getDbTimestamp(),
      message: statusMessage,
      breDecision: null,
      breScore: null,
      riskScore: null,
      requiresManualReview: true,
      brePending: true,
      failedRules: [],
      evaluationId: null
    };
  }

  /**
   * Get User Loan Applications
   */
  async getUserLoanApplications(userId, filters = {}) {
    const { status, page = 1, limit = 10 } = filters;

    let where = 'user_id = ?';
    const params = [userId];

    if (status) {
      where += ' AND application_status = ?';
      params.push(status);
    }

    const safeLimit = Math.max(1, parseInt(limit) || 10);
    const safeOffset = Math.max(0, (parseInt(page) - 1) * safeLimit);

    const listColumns =
      'id, lead_id, loan_account_number, application_status, principal_amount, approved_amount, ' +
      'tenure_days, purpose, created_at, submitted_at, disbursed_at, due_date, ' +
      'disbursement_amount, total_repayment_amount';

    const applicationsPromise = db.queryAll(
      `SELECT ${listColumns} FROM ${TABLES.LOAN_APPLICATIONS}
       WHERE ${where}
       ORDER BY created_at DESC
       LIMIT ${safeLimit} OFFSET ${safeOffset}`,
      params
    );

    let applications;
    let total;
    // Fast-path: On page 1, if results are less than safeLimit, avoid extra count query
    if (safeOffset === 0) {
      applications = await applicationsPromise;
      if (applications.length < safeLimit) {
        total = applications.length;
      } else {
        total = await db.count(TABLES.LOAN_APPLICATIONS, where, params);
      }
    } else {
      [applications, total] = await Promise.all([
        applicationsPromise,
        db.count(TABLES.LOAN_APPLICATIONS, where, params)
      ]);
    }
    await attachNextPendingDueDates(applications);

    return {
      applications,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total,
        totalPages: Math.ceil(total / limit)
      }
    };
  }

  /**
   * Get Loan Application Details (customer — slim; no BRE / Digio raw payloads)
   */
  async getLoanApplicationDetails(userId, applicationId) {
    const application = await db.select(
      TABLES.LOAN_APPLICATIONS,
      CUSTOMER_APPLICATION_COLUMNS,
      'id = ? AND user_id = ?',
      [applicationId, userId]
    );
    if (application) {
      await attachNextPendingDueDate(application);
    }

    if (!application) {
      throw new Error('Loan application not found');
    }

    const customerApp = formatCustomerApplication(application);

    if (REPAYMENT_CUSTOMER_STATUSES.includes(application.application_status)) {
      const [disbursements, bankDetails, repaymentAgg] = await Promise.all([
        db.selectAll(
          TABLES.DISBURSEMENTS,
          'id, amount, disbursed_at, transaction_id, status',
          'loan_application_id = ?',
          [applicationId],
          'ORDER BY disbursed_at DESC'
        ),
        db.select(
          TABLES.DISBURSAL_BANK_DETAILS,
          'bank_name, account_holder_name, account_number_masked, ifsc_code, account_type',
          'user_id = ? AND is_primary = 1',
          [userId]
        ),
        fetchRepaymentAggregate(applicationId),
      ]);

      const repaymentSummary = formatRepaymentSummary(repaymentAgg, application.due_date || null);

      return {
        view: 'active_loan',
        application: customerApp,
        disbursements,
        bankDetails: bankDetails || null,
        repaymentSummary,
      };
    }

    const results = await Promise.allSettled([
      db.selectAll(
        TABLES.RESIDENCE_PROOFS,
        'id, document_type, document_url, file_format, verification_status',
        'loan_application_id = ?',
        [applicationId]
      ),
      db.selectAll(
        TABLES.REFERENCE_DETAILS,
        'id, reference_type, reference_name, reference_mobile, relationship, verification_status',
        'loan_application_id = ?',
        [applicationId]
      ),
      db.selectAll(
        TABLES.ESIGN_DOCUMENTS,
        'id, document_type, signed_document_url, esign_status, signed_at',
        'loan_application_id = ?',
        [applicationId],
        'ORDER BY created_at DESC'
      ),
      db.selectAll(
        TABLES.DISBURSEMENTS,
        'id, amount, disbursed_at, status',
        'loan_application_id = ?',
        [applicationId]
      ),
      db.selectAll(
        TABLES.APPLICATION_STEPS,
        'id, step_name, step_order, step_status, completed_at',
        'loan_application_id = ?',
        [applicationId],
        'ORDER BY step_order ASC'
      ),
      db.select(
        TABLES.EKYC_VERIFICATIONS,
        CUSTOMER_KYC_COLUMNS,
        'user_id = ? ORDER BY id DESC LIMIT 1',
        [userId]
      ),
    ]);

    const [residenceProofs, references, esignDocuments, disbursements, steps, kyc] = results.map((r) =>
      r.status === 'fulfilled' ? r.value : null
    );

    const uniqueEsignDocs = Array.isArray(esignDocuments)
      ? Object.values(
          esignDocuments.reduce((acc, doc) => {
            if (!acc[doc.document_type]) acc[doc.document_type] = doc;
            return acc;
          }, {})
        )
      : [];

    return {
      view: 'application',
      application: customerApp,
      residenceProofs: residenceProofs || [],
      references: references || [],
      esignDocuments: uniqueEsignDocs,
      disbursements: disbursements || [],
      steps: steps || [],
      kyc: kyc ? enrichKycRecord(kyc) : null,
    };
  }

  /**
   * Lightweight progress check — only fetches step statuses (no profile/KYC/bank/docs)
   * Used by getUserDashboardStatus to avoid redundant heavy queries.
   *
   * Steps are scoped to the current draft application when applicationId is set.
   * Pre-app (NULL) steps are only used when there is no draft yet — they must not
   * leak into a brand-new application and mark eligibility "Verified" without the form.
   */
  async getProgressStepsOnly(userId, applicationId = null) {
    let steps = [];

    const rawSteps = applicationId
      ? await db.queryAll(
          `SELECT step_name, step_status, completed_at, loan_application_id 
           FROM ${TABLES.APPLICATION_STEPS} 
           WHERE user_id = ? AND loan_application_id = ?
           ORDER BY completed_at DESC`,
          [userId, applicationId]
        )
      : await db.queryAll(
          `SELECT step_name, step_status, completed_at, loan_application_id 
           FROM ${TABLES.APPLICATION_STEPS} 
           WHERE user_id = ? AND loan_application_id IS NULL
           ORDER BY completed_at DESC`,
          [userId]
        );

    // Deduplicate by step_name (keep first = most recent by completed_at)
    const uniqueStepsMap = {};
    rawSteps.forEach(s => {
      if (!uniqueStepsMap[s.step_name]) {
        uniqueStepsMap[s.step_name] = s;
      }
    });
    steps = Object.values(uniqueStepsMap);

    const progress = PRE_SUBMIT_STEPS.map(step => {
      const completed = steps.find(s => s.step_name === step.name && s.step_status === STEP_STATUS.COMPLETED);
      return {
        ...step,
        status: completed ? STEP_STATUS.COMPLETED : STEP_STATUS.PENDING,
        completedAt: completed?.completed_at || null
      };
    });

    const completedCount = progress.filter(p => p.status === STEP_STATUS.COMPLETED).length;
    const progressPercent = Math.round((completedCount / PRE_SUBMIT_STEPS.length) * 100);

    return {
      steps: progress,
      completedSteps: completedCount,
      totalSteps: PRE_SUBMIT_STEPS.length,
      progressPercent,
      currentStep: progress.find(p => p.status === STEP_STATUS.PENDING)?.name || 'review'
    };
  }

  /**
   * Get Application Progress (Full) — includes profile, KYC, bank, documents
   * Used by Review step form and application details
   */
  async getApplicationProgress(userId, applicationId = null) {
    const referenceWhere = applicationId ? 'loan_application_id = ?' : 'user_id = ?';
    const referenceParams = [applicationId || userId];
    const documentWhere = applicationId ? 'loan_application_id = ?' : 'user_id = ?';
    const documentParams = [applicationId || userId];

    const entitiesPromise = Promise.all([
      db.select(
        TABLES.USER_PROFILES,
        'id, user_id, full_name, current_address, address, city, state, pincode, pancard, pancard_verified, personal_email, personal_email_verified, office_email, office_email_verified, mobile, dob, gender, employment_type, company_name, company_type, salary_mode, current_job_joining_date, total_work_experience_months, net_monthly_income, next_salary_date, max_loan_amount, max_tenure_days, profile_completion_percent, residence_since_months, eligibility_status, eligibility_checked_at, user_type, updated_at',
        'user_id = ?',
        [userId]
      ),
      db.select(
        TABLES.EKYC_VERIFICATIONS,
        'id, user_id, kyc_type, verification_status, digio_request_id, digilocker_code, aadhaar_number_masked, aadhaar_name, aadhaar_dob, aadhaar_gender, aadhaar_address, aadhaar_photo_url, verification_response, verified_at, created_at, updated_at',
        'user_id = ?',
        [userId]
      ),
      db.select(
        TABLES.DISBURSAL_BANK_DETAILS,
        'id, account_holder_name, account_number, account_number_masked, ifsc_code, bank_name, branch_name, account_type, upi_id, is_verified, penny_drop_status',
        'user_id = ? AND is_primary = 1',
        [userId]
      ),
      db.selectAll(
        TABLES.REFERENCE_DETAILS,
        'id, loan_application_id, reference_type, reference_name, reference_mobile, reference_email, relationship, reference_relationship, verification_status, created_at',
        referenceWhere,
        referenceParams,
        'ORDER BY created_at DESC LIMIT 2'
      ),
      db.selectAll(
        TABLES.RESIDENCE_PROOFS,
        'id, user_id, loan_application_id, document_type, document_url, file_format, address_line1, city, state, pincode, ocr_status, verification_status, verified_at, created_at, updated_at',
        documentWhere,
        documentParams
      ),
      db.select(
        'tbl_selfie_uploads',
        'id, selfie_url, verification_status, status, face_match_score, face_match_status, liveness_check, uploaded_at, created_at, updated_at, wf_status, wf_reason_code, wf_customer_message, wf_retry_count, wf_max_retry',
        'user_id = ? ORDER BY id DESC LIMIT 1',
        [userId]
      ),
      db.select(
        'tbl_bank_statements',
        'id, loan_application_id, bank_name, account_number, statement_url, file_format, analysis_status, uploaded_at, created_at',
        documentWhere + ' ORDER BY created_at DESC LIMIT 1',
        documentParams
      ),
      db.selectAll(
        'tbl_salary_slips',
        'id, loan_application_id, file_url, file_format, month_tag, verification_status, uploaded_at, created_at',
        documentWhere,
        documentParams,
        'ORDER BY created_at DESC'
      )
    ]);

    let stepData = await this.getProgressStepsOnly(userId, applicationId);
    let [profile, kyc, bank, refs, residence, selfie, statement, salarySlips] = await entitiesPromise;
    if (applicationId && stepData.currentStep === 'ekyc') {
      const carried = await carryForwardVerifiedEkyc(userId, applicationId).catch((err) => {
        console.error('[LoanService] eKYC carry-forward failed:', err.message);
        return false;
      });
      if (carried) {
        const [refreshedSteps, refreshedKyc] = await Promise.all([
          this.getProgressStepsOnly(userId, applicationId),
          db.select(
            TABLES.EKYC_VERIFICATIONS,
            'id, user_id, kyc_type, verification_status, digio_request_id, digilocker_code, aadhaar_number_masked, aadhaar_name, aadhaar_dob, aadhaar_gender, aadhaar_address, aadhaar_photo_url, verification_response, verified_at, created_at, updated_at',
            'user_id = ?',
            [userId]
          ),
        ]);
        stepData = refreshedSteps;
        kyc = refreshedKyc;
      }
    }

    return {
      ...stepData,
      // Data summary for Review step
      profile,
      kyc: enrichKycRecord(kyc),
      bankDetails: bank ? {
        ...bank,
        account_number: undefined,
        account_number_masked: bank.account_number_masked || (bank.account_number ? '******' + bank.account_number.slice(-4) : null)
      } : null,
      references: refs,
      residenceProofs: residence,
      selfie: enrichSelfieRecord(selfie ? {
        id: selfie.id,
        selfie_url: selfie.selfie_url,
        url: selfie.selfie_url,
        verification_status: selfie.verification_status,
        status: selfie.status,
        face_match_score: selfie.face_match_score,
        face_match_status: selfie.face_match_status,
        liveness_check: selfie.liveness_check,
        uploaded_at: selfie.uploaded_at || selfie.created_at,
        wf_status: selfie.wf_status,
        wf_reason_code: selfie.wf_reason_code,
        wf_customer_message: selfie.wf_customer_message,
        wf_retry_count: selfie.wf_retry_count,
        wf_max_retry: selfie.wf_max_retry
      } : null),
      bankStatement: enrichBankStatement(statement),
      salarySlips: salarySlips
    };
  }

  /**
   * Get User Dashboard Status
   */
  async getUserDashboardStatus(userId, options = {}) {
    const REPAYMENT_CUSTOMER_STATUSES = ['disbursed', 'closed', 'closed_without_full_penalty', 'defaulted'];

    // Phase 1: Profile + active app + rejected (skip KYC until we know it's needed)
    const phase1 = await Promise.allSettled([
      db.select(TABLES.USER_PROFILES, PROFILE_DASHBOARD_COLUMNS, 'user_id = ?', [userId]),
      hasActiveApplication(userId, { attachDueDate: false }),
      db.queryAll(
        `SELECT id, lead_id, loan_account_number, application_status, rejection_reason, created_at
         FROM ${TABLES.LOAN_APPLICATIONS}
         WHERE user_id = ? AND application_status IN (?, ?, ?)
         ORDER BY created_at DESC LIMIT 1`,
        [userId, APPLICATION_STATUS.REJECTED, APPLICATION_STATUS.CANCELLED, 'offer_rejected']
      )
    ]);
    if (phase1[1].status === 'rejected') {
      console.error('[getUserDashboardStatus] fetchActiveApplication failed:', phase1[1].reason?.message || phase1[1].reason);
    }
    const [profile, existingAppRaw, lastRejectedApps] = phase1.map((r) =>
      r.status === 'fulfilled' ? r.value : null
    );
    const existingApp = existingAppRaw;

    if (!profile) {
      return {
        eligibilityCompleted: false,
        currentStep: 'eligibility',
        profile: null,
        canApplyForLoan: false
      };
    }

    const eligibilityCompleted = profile.eligibility_status === ELIGIBILITY_STATUS.ELIGIBLE;

    // Auto-sync e-sign if application is pending e-sign (covers missed/delayed Digio/Digitap webhooks)
    if (
      existingApp &&
      (existingApp.application_status === APPLICATION_STATUS.ESIGN_PENDING ||
        existingApp.application_status === 'esign_pending')
    ) {
      let docId = existingApp.esign_request_id || null;
      let esignProvider = null;
      {
        const esignRow = await db.select(
          TABLES.ESIGN_DOCUMENTS,
          'esign_request_id, esign_response, esign_provider',
          'loan_application_id = ? AND document_type = ? ORDER BY id DESC LIMIT 1',
          [existingApp.id, 'loan_agreement']
        );
        if (!docId) docId = esignRow?.esign_request_id || null;
        if (esignRow?.esign_response) {
          existingApp._esign_response = esignRow.esign_response;
        }
        esignProvider = String(esignRow?.esign_provider || '').toLowerCase() || null;
      }
      if (docId) {
        try {
          const esignService = require('../../../kyc/services/esignService');
          if (esignProvider === 'digio') {
            const digioService = require('../../../../services/kyc/digioService');
            const { isDigioDocumentSigned } = require('../../../../services/kyc/digioService');
            const meta = await digioService.getDocumentDetails(docId);
            if (isDigioDocumentSigned(meta)) {
              console.log(
                `[DashboardStatus] Digio e-sign complete for doc ${docId}, auto-completing app ${existingApp.id}`
              );
              await esignService.handleEsignCompletion(docId);
              existingApp.application_status = APPLICATION_STATUS.ESIGN_COMPLETED;
              existingApp.esign_status = 'signed';
            }
          } else {
            const digitapEsignService = require('../../../../services/kyc/digitapEsignService');
            const meta = await digitapEsignService.getEsignDoc(docId);
            if (digitapEsignService.isDigitapEsignComplete(meta)) {
              console.log(
                `[DashboardStatus] Digitap e-sign complete for doc ${docId}, auto-completing app ${existingApp.id}`
              );
              await esignService.handleEsignCompletion(docId, {
                downloadUrl: meta.downloadUrl,
                signers: meta.signers,
              });
              existingApp.application_status = APPLICATION_STATUS.ESIGN_COMPLETED;
              existingApp.esign_status = 'signed';
            }
          }
        } catch (liveSyncErr) {
          console.warn(
            `[DashboardStatus] E-sign live sync check for doc ${docId}: ${liveSyncErr.message}`
          );
        }
      }
    }

    if (
      existingApp &&
      String(existingApp.application_status || '').toLowerCase() === 'payment_pending'
    ) {
      const esignRow = await db.select(
        TABLES.ESIGN_DOCUMENTS,
        'esign_request_id, esign_response',
        'loan_application_id = ? AND document_type = ? ORDER BY id DESC LIMIT 1',
        [existingApp.id, 'loan_agreement']
      );
      if (esignRow) {
        existingApp.esign_request_id =
          esignRow.esign_request_id || existingApp.esign_request_id || null;
        existingApp._esign_response = esignRow.esign_response || null;
      }
    }

    const offerCustomerPhase = isOfferCustomerPhase(existingApp);
    const postDraftApp = existingApp && existingApp.application_status !== APPLICATION_STATUS.DRAFT;
    const repaymentCustomerPhase =
      existingApp && REPAYMENT_CUSTOMER_STATUSES.includes(existingApp.application_status);

    if (
      repaymentCustomerPhase &&
      existingApp.application_status === APPLICATION_STATUS.DISBURSED &&
      !options._skipAutoClose
    ) {
      const appId = existingApp.id;
      setImmediate(() => {
        const loanClosureService = require('../closure/loanClosureService');
        loanClosureService.tryCloseLoanIfFullyPaid(appId).catch(() => {});
      });
    }

    // Active loan: minimal payload (no KYC blob, onboarding steps, or offer card data)
    if (repaymentCustomerPhase) {
      const [repaymentAgg, settlementRecord, bankRow, creditEligibilityRaw] = await Promise.allSettled([
        fetchRepaymentAggregate(existingApp.id),
        db.select(
          'tbl_settlement_requests',
          'id, proposed_settlement_amount, proposed_settlement_amount AS settlement_amount, valid_until_date, valid_until_date AS valid_until, status',
          'loan_application_id = ? AND status = ?',
          [existingApp.id, 'approved']
        ),
        db.select(
          TABLES.DISBURSAL_BANK_DETAILS,
          'bank_name, account_number_masked, account_holder_name',
          'user_id = ? AND is_primary = 1',
          [userId]
        ),
        require('../credit-policy/creditPolicyService').evaluateReloanEligibility(userId).catch(() => ({
          allowed: true,
          code: 'ELIGIBLE',
          userMessage: '',
        })),
      ]).then((results) => results.map((r) => (r.status === 'fulfilled' ? r.value : null)));
      const creditEligibility = creditEligibilityRaw || { allowed: true, code: 'ELIGIBLE', userMessage: '' };

      const repaymentSummary = formatRepaymentSummary(
        repaymentAgg,
        existingApp.repayment_due_date || existingApp.due_date || null
      );

      return {
        dashboardPhase: 'repayment',
        eligibilityCompleted: true,
        eligibilityStatus: profile.eligibility_status,
        currentStep: null,
        maxLoanAmount: profile.max_loan_amount,
        canApplyForLoan: false,
        showApplyButton: false,
        customerContext: buildCustomerContext({
          existingApp,
          creditEligibility,
          repaymentSummary,
        }),
        profile: {
          full_name: profile.full_name,
          mobile: profile.mobile,
        },
        existingApplication: {
          id: existingApp.id,
          lead_id: existingApp.lead_id || null,
          loan_account_number: existingApp.loan_account_number || null,
          application_status: existingApp.application_status,
          status: existingApp.application_status,
          principal_amount: existingApp.principal_amount,
          approved_amount: existingApp.approved_amount,
          tenure_days: existingApp.tenure_days,
          purpose: existingApp.purpose,
          created_at: existingApp.created_at,
          submitted_at: existingApp.submitted_at,
          disbursed_at: existingApp.disbursed_at,
          repayment_due_date: existingApp.repayment_due_date || existingApp.due_date,
          repayment_date: existingApp.repayment_due_date || existingApp.due_date,
          disbursement_amount: existingApp.disbursement_amount,
          total_repayment_amount: existingApp.total_repayment_amount,
          active_settlement: settlementRecord || null,
          bankSummary: bankRow
            ? {
                bank_name: bankRow.bank_name,
                account_number_masked: bankRow.account_number_masked,
                account_holder_name: bankRow.account_holder_name,
              }
            : null,
        },
        repaymentSummary,
      };
    }

    // Phase 2: steps, KYC, reapplication, and reloan eligibility together
    const progressAppId = (existingApp && existingApp.application_status === APPLICATION_STATUS.DRAFT) ? existingApp.id : null;

    const phase2 = await Promise.allSettled([
      eligibilityCompleted && !offerCustomerPhase
        ? db.select(
          TABLES.EKYC_VERIFICATIONS,
          KYC_DASHBOARD_COLUMNS,
          'user_id = ? ORDER BY id DESC LIMIT 1',
          [userId]
        )
        : Promise.resolve(null),
      offerCustomerPhase
        ? Promise.resolve({ steps: [], completedSteps: PRE_SUBMIT_STEPS.length, totalSteps: PRE_SUBMIT_STEPS.length, progressPercent: 100, currentStep: 'review' })
        : this.getProgressStepsOnly(userId, progressAppId),
      eligibilityCompleted ? this.getReapplicationData(userId, profile) : Promise.resolve({ isReturningUser: false }),
      require('../credit-policy/creditPolicyService').evaluateReloanEligibility(userId).catch(() => ({
        allowed: true,
        code: 'ELIGIBLE',
        userMessage: '',
      })),
    ]);
    const kyc = phase2[0].status === 'fulfilled' ? phase2[0].value : null;
    const progress = phase2[1].status === 'fulfilled' ? phase2[1].value : null;
    const reapplicationData = phase2[2].status === 'fulfilled' ? phase2[2].value : null;
    const creditEligibility = phase2[3].status === 'fulfilled' && phase2[3].value
      ? phase2[3].value
      : { allowed: true, code: 'ELIGIBLE', userMessage: '' };

    const safeProgress = progress || {
      steps: [],
      completedSteps: 0,
      totalSteps: PRE_SUBMIT_STEPS.length,
      progressPercent: 0,
      currentStep: 'eligibility'
    };

    // Journey UI must follow application_steps for this draft — not profile.eligibility_status alone.
    // Otherwise a new draft can show "Check Eligibility → Verified" and jump to Selfie.
    const eligibilityStepDone =
      !!safeProgress.steps?.find(
        (s) => s.name === 'eligibility' && s.status === STEP_STATUS.COMPLETED
      );
    const journeyEligibilityCompleted = progressAppId
      ? eligibilityStepDone
      : eligibilityCompleted && eligibilityStepDone;

    // Update profile completion using already calculated progressPercent (avoids redundant query)
    const completionPercent = safeProgress.progressPercent;
    if (eligibilityCompleted && profile.profile_completion_percent === 0 && completionPercent > 0) {
      profile.profile_completion_percent = completionPercent;
      const percent = completionPercent;
      setImmediate(() => {
        db.update(TABLES.USER_PROFILES, { profile_completion_percent: percent }, 'user_id = ?', [userId]).catch(() => {});
      });
    }

    const allStepsCompleted = safeProgress.completedSteps === PRE_SUBMIT_STEPS.length;
    const canApplyForLoan = eligibilityCompleted && allStepsCompleted && !existingApp && profile.profile_completion_percent === 100;

    // Phase 3: Fetch app-specific details
    let repaymentSummary = null;
    let bankDetails = null;
    let references = null;
    let selfie = null;
    let bankStatement = null;
    let salarySlips = null;
    let residenceProofs = null;
    let videoRejectionComment = null;
    let activeSettlement = null;

    const currentStepName = journeyEligibilityCompleted ? safeProgress.currentStep : 'eligibility';
    const needsMandate = Boolean(
      existingApp &&
      ['mandate_pending', 'esign_completed'].includes(existingApp.application_status) &&
      String(existingApp.mandate_status || '').toLowerCase() !== 'registered'
    );
    const needsReferences = !offerCustomerPhase && !postDraftApp && journeyEligibilityCompleted && ['reference', 'review', 'disbursal_bank', 'bank_statement'].includes(currentStepName);
    // Always load docs for draft apps once eligibility is done — Review must not see stale empty state
    const needsBankStatement = !offerCustomerPhase && !postDraftApp && journeyEligibilityCompleted;
    const needsSalarySlips = needsBankStatement;
    const needsResidenceProofs = !offerCustomerPhase && !postDraftApp && journeyEligibilityCompleted && ['ekyc', 'review'].includes(currentStepName);
    const needsSelfie = !offerCustomerPhase && journeyEligibilityCompleted && ['selfie', 'ekyc', 'reference', 'disbursal_bank', 'bank_statement', 'review'].includes(currentStepName);
    // Include bank during e-Mandate so failed-retry UI can show / update disbursal account
    const needsBank =
      needsMandate ||
      (!offerCustomerPhase &&
        (journeyEligibilityCompleted || postDraftApp) &&
        ['disbursal_bank', 'bank_statement', 'review'].includes(currentStepName));

    const phase3Fetches = [
      needsBank && reapplicationData?.bankDetails
        ? Promise.resolve(reapplicationData.bankDetails)
        : needsBank
          ? db.select(TABLES.DISBURSAL_BANK_DETAILS, BANK_DASHBOARD_COLUMNS, 'user_id = ? AND is_primary = 1', [userId])
          : Promise.resolve(null),
      needsReferences && reapplicationData?.references?.length
        ? Promise.resolve(reapplicationData.references)
        : needsReferences
          ? db.selectAll(
              TABLES.REFERENCE_DETAILS,
              'id, reference_type, reference_name, reference_mobile, reference_email, relationship, verification_status, created_at',
              'user_id = ?',
              [userId],
              'ORDER BY created_at DESC LIMIT 2'
            )
          : Promise.resolve([]),
      needsSelfie && reapplicationData?.selfieExists
        ? Promise.resolve(reapplicationData.selfieExists)
        : needsSelfie
          ? db.select(TABLES.SELFIE_UPLOADS, SELFIE_DASHBOARD_COLUMNS, 'user_id = ? ORDER BY id DESC LIMIT 1', [userId])
          : Promise.resolve(null),
      needsBankStatement
        ? db.select(
          TABLES.BANK_STATEMENTS,
          BANK_STATEMENT_COLUMNS,
          progressAppId ? 'user_id = ? AND loan_application_id = ? ORDER BY created_at DESC LIMIT 1' : 'user_id = ? ORDER BY created_at DESC LIMIT 1',
          progressAppId ? [userId, progressAppId] : [userId]
        )
        : Promise.resolve(null),
      needsSalarySlips
        ? db.selectAll(
          TABLES.SALARY_SLIPS,
          SALARY_SLIP_COLUMNS,
          progressAppId ? 'loan_application_id = ?' : 'user_id = ?',
          [progressAppId || userId],
          'ORDER BY created_at DESC LIMIT 6'
        )
        : Promise.resolve([]),
      needsResidenceProofs && reapplicationData?.residenceProofs?.length
        ? Promise.resolve(reapplicationData.residenceProofs)
        : needsResidenceProofs
          ? db.selectAll(
              TABLES.RESIDENCE_PROOFS,
              'id, document_type, document_url, cloudinary_public_id, file_format, verification_status',
              progressAppId
                ? 'user_id = ? AND loan_application_id = ? AND (verification_status != ? OR verification_status IS NULL)'
                : 'user_id = ? AND (verification_status != ? OR verification_status IS NULL)',
              progressAppId ? [userId, progressAppId, 'rejected'] : [userId, 'rejected'],
              'ORDER BY created_at DESC LIMIT 8'
            )
          : Promise.resolve([])
    ];

    const needsAppExtras = Boolean(existingApp && !offerCustomerPhase);
    const videoPhaseStatuses = [
      'video_declaration_pending', 'video_declaration_submitted',
      'video_declaration_rejected', 'offer_accepted',
    ];
    const needsVideoRow = needsAppExtras || (existingApp && videoPhaseStatuses.includes(existingApp.application_status));
    const wantsOfferSummary = Boolean(
      existingApp &&
      !repaymentCustomerPhase &&
      (offerCustomerPhase ||
        OFFER_VIEW_STATUSES.filter((s) => !REPAYMENT_CUSTOMER_STATUSES.includes(s)).includes(
          existingApp.application_status
        ))
    );
    const wantsLan = Boolean(
      existingApp &&
      !existingApp.loan_account_number &&
      shouldIssueLoanAccount(existingApp.application_status)
    );

    const phase3Results = await Promise.allSettled([
      ...phase3Fetches,
      needsAppExtras ? fetchRepaymentAggregate(existingApp.id) : Promise.resolve(null),
      needsVideoRow
        ? db.select(
          TABLES.VIDEO_DECLARATIONS,
          'rejection_comment, status',
          'loan_application_id = ? ORDER BY id DESC LIMIT 1',
          [existingApp.id]
        )
        : Promise.resolve(null),
      needsAppExtras
        ? db.select(
          'tbl_settlement_requests',
          'id, proposed_settlement_amount, proposed_settlement_amount AS settlement_amount, valid_until_date, valid_until_date AS valid_until, status',
          'loan_application_id = ? AND status = ?',
          [existingApp.id, 'approved']
        )
        : Promise.resolve(null),
      needsMandate
        ? db.select(
          TABLES.MANDATE_REGISTRATIONS,
          'id, access_key, status, nach_txn_id, authorization_url, failure_reason',
          'loan_application_id = ? ORDER BY id DESC LIMIT 1',
          [existingApp.id]
        )
        : Promise.resolve(null),
      wantsOfferSummary
        ? attachRevisionInfo(buildCustomerOfferView(existingApp, profile), existingApp)
        : Promise.resolve(null),
      wantsLan
        ? assignLoanAccountNumber(existingApp.id).catch((e) => {
          console.error('[LAN] dashboard offer:', e.message);
          return null;
        })
        : Promise.resolve(null),
    ]);
    const pick = (i, fallback = null) =>
      phase3Results[i]?.status === 'fulfilled' ? phase3Results[i].value : fallback;
    phase3Results.forEach((r, i) => {
      if (r.status === 'rejected') {
        console.error('[getUserDashboardStatus] phase3 fetch failed:', i, r.reason?.message || r.reason);
      }
    });

    const bank = pick(0);
    const refs = pick(1, []);
    const selfieData = pick(2);
    const statementData = pick(3);
    const slipsData = pick(4, []);
    const residenceData = pick(5, []);
    const repaymentAgg = pick(6);
    const videoRecord = pick(7);
    const settlementRecord = pick(8);
    const mandateRow = pick(9);
    const offerSummary = pick(10);
    const issuedLan = pick(11);

    bankDetails = bank;
    references = refs;
    selfie = enrichSelfieRecord(
      selfieData ? { ...selfieData, url: selfieData.selfie_url } : null
    );
    bankStatement = enrichBankStatement(statementData);
    salarySlips = slipsData || [];
    residenceProofs = needsResidenceProofs ? (residenceData || []) : null;

    if (needsAppExtras) {
      videoRejectionComment = videoRecord?.rejection_comment || null;
      activeSettlement = settlementRecord || null;
      repaymentSummary = formatRepaymentSummary(
        repaymentAgg,
        existingApp.repayment_due_date || existingApp.due_date || null
      );
      if (repaymentSummary?.nextDueDate && !existingApp.repayment_due_date) {
        existingApp.repayment_due_date = repaymentSummary.nextDueDate;
      }
    }

    if (issuedLan) {
      existingApp.loan_account_number = issuedLan;
    }

    let videoDeclarationStatus = null;
    if (existingApp && videoPhaseStatuses.includes(existingApp.application_status)) {
      videoDeclarationStatus = videoRecord?.status || (existingApp.video_declaration_url ? 'submitted' : 'pending');
    }

    const mandateStatus = String(
      existingApp?.mandate_status || mandateRow?.status || ''
    ).toLowerCase();
    const mandateFailed = mandateStatus === 'failed';
    const mandateFailureReason = mandateFailed
      ? String(
          mandateRow?.failure_reason ||
            'Bank rejected auto-debit. Please update your bank details and try again.'
        ).trim()
      : null;

    let mandateAuthUrl = null;
    const apiBase = String(process.env.API_PUBLIC_URL || process.env.BACKEND_URL || '').replace(/\/$/, '');
    // Never return a dead auth link after failure — customer must update bank and start a new mandate
    if (needsMandate && mandateRow && !mandateFailed) {
      mandateAuthUrl =
        mandateRow.authorization_url ||
        (mandateRow.nach_txn_id && apiBase
          ? `${apiBase}/api/v1/payment/easebuzz/autocollect/redirect/${encodeURIComponent(mandateRow.nach_txn_id)}`
          : null);
    }

    const isBankVerifiedForMandate =
      bankDetails &&
      (Number(bankDetails.is_verified) === 1 ||
        Number(bankDetails.is_manual_verified) === 1 ||
        String(bankDetails.penny_drop_status || '').toLowerCase() === 'success');

    // Auto-initiate only when no mandate exists yet. Failed mandates wait for customer bank fix + Retry.
    if (needsMandate && !mandateAuthUrl && isBankVerifiedForMandate && !mandateRow) {
      try {
        const mandateService = require('../../../kyc/services/mandateService');
        const autoInit = await mandateService.initiateMandateAfterEsign(existingApp.id, 'NACH');
        if (autoInit?.reloan) {
          existingApp.application_status = APPLICATION_STATUS.PAYMENT_PENDING;
          existingApp.customer_status = APPLICATION_STATUS.PAYMENT_PENDING;
          existingApp.mandate_status = 'registered';
          mandateAuthUrl = null;
        } else if (autoInit?.success) {
          mandateAuthUrl = autoInit.authLink || autoInit.authorizationUrl || autoInit.data?.authLink || null;
        }
      } catch (autoMandateErr) {
        console.warn('[Dashboard] Auto-initiate mandate after e-sign failed:', autoMandateErr.message);
      }
    }

    const lastRejectedApp = lastRejectedApps?.[0] || null;
    const customerContext = buildCustomerContext({
      existingApp,
      creditEligibility,
      reapplicationData,
      repaymentSummary,
      lastRejectedApp,
      eligibilityCompleted,
    });

    return {
      dashboardPhase: 'application',
      eligibilityCompleted: journeyEligibilityCompleted,
      eligibilityStatus: profile.eligibility_status,
      currentStep: journeyEligibilityCompleted ? safeProgress.currentStep : 'eligibility',
      maxLoanAmount: profile.max_loan_amount,
      canApplyForLoan,
      showApplyButton: canApplyForLoan,
      applicationButtonText: canApplyForLoan ? 'Apply for Loan' : 'Complete All Steps First',
      profile: offerCustomerPhase ? { full_name: profile.full_name, mobile: profile.mobile } : profile,
      kyc: offerCustomerPhase ? null : enrichKycRecord(kyc),
      bankDetails: offerCustomerPhase && !needsMandate ? null : bankDetails,
      references: offerCustomerPhase ? null : references,
      selfie: offerCustomerPhase ? null : selfie,
      bankStatement: offerCustomerPhase ? null : bankStatement,
      salarySlips: offerCustomerPhase ? null : salarySlips,
      residenceProofs: offerCustomerPhase ? null : residenceProofs,
      progress: safeProgress,
      repaymentSummary,
      offerSummary,
      videoDeclarationStatus,
      existingApplication: existingApp ? {
        id: existingApp.id,
        lead_id: existingApp.lead_id || null,
        loan_account_number: existingApp.loan_account_number || null,
        application_status: existingApp.application_status,
        status: existingApp.application_status,
        principal_amount: existingApp.principal_amount,
        approved_amount: existingApp.approved_amount,
        tenure_days: existingApp.tenure_days,
        purpose: existingApp.purpose,
        created_at: existingApp.created_at,
        submitted_at: existingApp.submitted_at,
        repayment_due_date: existingApp.repayment_due_date,
        repayment_date: existingApp.repayment_date || existingApp.due_date || null,
        disbursement_amount: existingApp.disbursement_amount,
        total_repayment_amount: existingApp.total_repayment_amount,
        video_rejection_comment: videoRejectionComment,
        video_declaration_url: existingApp.video_declaration_url,
        esign_request_id: existingApp.esign_request_id || null,
        ...(() => {
          try {
            const digitapEsignService = require('../../../../services/kyc/digitapEsignService');
            const digioSession = digitapEsignService.readStoredDigioEsignSession(
              existingApp._esign_response
            );
            const stored =
              digioSession.signingLink ||
              digitapEsignService.readStoredSigningLink(existingApp._esign_response);
            let esign_signing_url = null;
            if (stored && /digio\.in/i.test(stored)) esign_signing_url = stored;
            else if (stored) esign_signing_url = stored;
            else {
              esign_signing_url = digitapEsignService.resolveSigningUrl({
                eSignUrl: null,
                docId: existingApp.esign_request_id,
              });
            }
            return {
              esign_signing_url,
              esign_token_id: digioSession.tokenId || null,
              esign_identifier: digioSession.identifier || null,
            };
          } catch {
            return {
              esign_signing_url: null,
              esign_token_id: null,
              esign_identifier: null,
            };
          }
        })(),
        esign_status: existingApp.esign_status || null,
        active_settlement: activeSettlement,
        mandate_auth_url: mandateAuthUrl,
        mandate_status: mandateStatus || null,
        mandate_failure_reason: mandateFailureReason,
        reloan_auto_submit: existingApp.reloan_auto_submit || null,
        reloan_initiated_by: existingApp.reloan_initiated_by || null,
        reloan_error: existingApp.reloan_error || null,
      } : null,
      lastRejectedApplication: lastRejectedApp ? {
        id: lastRejectedApp.id,
        leadId: lastRejectedApp.lead_id,
        loanAccountNumber: lastRejectedApp.loan_account_number || null,
        status: lastRejectedApp.application_status,
      } : null,
      reapplicationData,
      creditEligibility,
      customerContext,
    };
  }

  /**
   * Mark a specific step as complete
   * @param {number} userId - User ID
   * @param {string} stepName - Name of the step to mark complete
   * @param {object} data - Optional step-specific data (e.g., eKYC data)
   */
  async completeStep(userId, stepName, data = {}, applicationId = null) {
    // Do not assertCanApply here — bureau/policy gates belong on apply/eligibility.
    // Mid-journey step complete (bank_statement, ekyc, etc.) must not 500 on BUREAU_OVERDUE.

    // Validate step name
    const validSteps = APPLICATION_STEPS.map(s => s.name);
    if (!validSteps.includes(stepName)) {
      throw new Error(`Invalid step name: ${stepName}`);
    }

    // Handle eKYC step - store Aadhaar data (never downgrade DigiLocker verified)
    if (stepName === 'ekyc' && data.aadhaar) {
      // Validate aadhaar length (should be 12 digits)
      if (!data.aadhaar || data.aadhaar.length !== 12) {
        throw new Error('Invalid Aadhaar number format - must be 12 digits');
      }

      // Prefer completing Digitap DigiLocker if customer finished AA but webhook lagged
      try {
        const kycService = require('../../../kyc/services/kycService');
        await kycService.syncDigitapDigilockerIfReady(userId);
      } catch (syncErr) {
        console.error('[completeStep ekyc] DigiLocker sync skipped:', syncErr.message);
      }

      const ekycAfterSync = await db.select(
        'tbl_ekyc_verifications',
        'id, verification_status, kyc_type, digilocker_code, digio_request_id, aadhaar_name, aadhaar_number_masked',
        'user_id = ? ORDER BY id DESC LIMIT 1',
        [userId]
      );

      const statusNow = String(ekycAfterSync?.verification_status || '').toLowerCase();
      const digilockerOk =
        data.digilockerVerified === true ||
        statusNow === 'verified';
      const hasDigitapTxn = Boolean(
        ekycAfterSync?.digilocker_code ||
        ekycAfterSync?.digio_request_id
      );

      // Already DigiLocker-verified (or client says so): do not clobber to pending/manual
      if (digilockerOk || (hasDigitapTxn && statusNow === 'verified')) {
        // Document uploads continue; KYC identity row stays verified
      } else if (hasDigitapTxn && ['initiated', 'pending', 'in_progress'].includes(statusNow)) {
        // DigiLocker session still open — keep digitap row; only refresh masked aadhaar if empty
        const patch = {
          updated_at: getDbTimestamp(),
        };
        if (!ekycAfterSync?.aadhaar_name && data.aadhaar) {
          patch.aadhaar_number_masked = '********' + String(data.aadhaar).slice(-4);
        }
        if (ekycAfterSync?.id && Object.keys(patch).length > 1) {
          await db.update('tbl_ekyc_verifications', patch, 'id = ?', [ekycAfterSync.id]);
        }
      } else {
        const ekycData = {
          // Mask all but last 4 digits - fixed asterisk count for security
          aadhaar_number_masked: '********' + data.aadhaar.slice(-4),
          verification_status: 'pending',
          kyc_type: 'manual',
          verified_at: null,
          verification_response: JSON.stringify({
            source: 'customer_manual_submission',
            submitted_at: getDbTimestamp()
          }),
          updated_at: getDbTimestamp()
        };

        if (ekycAfterSync?.id) {
          await db.update(
            'tbl_ekyc_verifications',
            ekycData,
            'id = ?',
            [ekycAfterSync.id]
          );
        } else {
          await db.insert('tbl_ekyc_verifications', {
            user_id: userId,
            ...ekycData,
            created_at: getDbTimestamp()
          });
        }
      }
    }

    // "Use previous" references: copy the last lead's references (with verification + call audio links)
    if (stepName === 'reference') {
      try {
        const currentApp = await db.select(
          TABLES.LOAN_APPLICATIONS,
          'id',
          'user_id = ? AND application_status = ?',
          [userId, APPLICATION_STATUS.DRAFT]
        );
        if (currentApp?.id) {
          await carryForwardReferences(userId, currentApp.id);
        }
      } catch (linkErr) {
        console.error(`[LoanService] Error linking previous ${stepName}:`, linkErr);
        // Non-blocking for the step completion
      }
    }

    // AA + salary path: consent accepted is enough to complete the step.
    // Report persist continues asynchronously (status poll / webhook).
    let aaBankStatement = null;
    let aaSyncing = false;
    if (
      stepName === 'bank_statement' &&
      data &&
      String(data.source || '') === 'aa_with_salary'
    ) {
      const progressAppId =
        applicationId || (await hasActiveApplication(userId))?.id || null;
      if (!progressAppId) {
        const err = new Error('Application not found for bank statement step');
        err.statusCode = 400;
        throw err;
      }
      const creditDecisionService = require('../../../credit-decision/services/creditDecisionService');
      const prepared = await creditDecisionService.prepareAaOnboardingForStepComplete(
        progressAppId,
        userId
      );
      if (!prepared?.ok) {
        const failedStatus = prepared?.status || 'failed';
        const err = new Error(
          prepared?.reason === 'no_aa_session'
            ? 'Bank Account Aggregator consent was not found. Connect your bank again or upload a PDF statement.'
            : `Bank Account Aggregator consent ${failedStatus}. Connect your bank again or upload a PDF statement.`
        );
        err.statusCode = 400;
        err.code = 'AA_CONSENT_REQUIRED';
        err.reason = prepared?.reason || 'aa_not_accepted';
        throw err;
      }
      aaSyncing = Boolean(prepared.syncing);
      aaBankStatement = enrichBankStatement(prepared.bankStatement);
    }

    // Update the step status
    await updateApplicationStep(userId, stepName, STEP_STATUS.COMPLETED, applicationId);

    const progressAppId = applicationId || (await hasActiveApplication(userId))?.id || null;
    const progress = await this.getProgressStepsOnly(userId, progressAppId);

    // If esign step is completed, update the application status to 'esign_completed'
    if (stepName === 'esign') {
      const application = await db.select(
        TABLES.LOAN_APPLICATIONS,
        'id, application_status, mandate_status',
        'user_id = ? AND application_status = ?',
        [userId, APPLICATION_STATUS.ESIGN_PENDING]
      );

      if (application) {
        // If video is already verified, move to 'mandate_pending'
        // — unless mandate already registered (reloan) → payment_pending
        // If video is not verified yet, stay in 'esign_completed' (Customer Signed)
        const videoDeclaration = await db.select(TABLES.VIDEO_DECLARATIONS, 'status', 'loan_application_id = ? ORDER BY id DESC LIMIT 1', [application.id]);
        const isVideoVerified = videoDeclaration?.status === 'verified';
        const mandateAlreadyRegistered =
          String(application.mandate_status || '').toLowerCase() === 'registered';
        const newStatus = !isVideoVerified
          ? APPLICATION_STATUS.ESIGN_COMPLETED
          : mandateAlreadyRegistered
            ? APPLICATION_STATUS.PAYMENT_PENDING
            : APPLICATION_STATUS.MANDATE_PENDING;

        await db.update(TABLES.LOAN_APPLICATIONS, {
          application_status: newStatus,
          customer_status:
            newStatus === APPLICATION_STATUS.PAYMENT_PENDING
              ? APPLICATION_STATUS.PAYMENT_PENDING
              : 'esign_completed',
          internal_status: newStatus,
          esign_completed_at: getDbTimestamp(),
          updated_at: getDbTimestamp()
        }, 'id = ?', [application.id]);

        const { clearApplicationStakeholderCaches } = require('../../../../middleware/cacheMiddleware');
        const { clearApplicationDetailCache } = require('../../../admin/services/applications/applicationCache');
        await clearApplicationStakeholderCaches(application.id);
        clearApplicationDetailCache(application.id);
        if (application.application_status !== newStatus) {
          try {
            const statusAuditService = require('../journey/statusAuditService');
            await statusAuditService.logApplicationStatusChange({
              applicationId: application.id,
              previousStatus: application.application_status,
              newStatus,
              userId,
              reason: 'Customer completed e-sign',
            });
          } catch (auditErr) {
            console.error('[LoanService] e-sign status audit failed:', auditErr.message);
          }
        }

        // Record the e-sign event in tbl_esign_documents so admin can see signed status
        try {
          const existingEsignDoc = await db.select(TABLES.ESIGN_DOCUMENTS, 'id',
            'loan_application_id = ? AND document_type = ?', [application.id, 'loan_agreement']);

          if (existingEsignDoc) {
            await db.update(TABLES.ESIGN_DOCUMENTS, {
              esign_status: 'signed',
              signed_at: getDbTimestamp(),
              updated_at: getDbTimestamp()
            }, 'id = ?', [existingEsignDoc.id]);
          } else {
            await db.insert(TABLES.ESIGN_DOCUMENTS, {
              loan_application_id: application.id,
              user_id: userId,
              document_type: 'loan_agreement',
              esign_status: 'signed',
              signed_at: getDbTimestamp(),
              created_at: getDbTimestamp()
            });
          }
        } catch (esignErr) {
          console.error('[LoanService] Failed to record esign document:', esignErr.message);
          // Don't fail the step completion if esign doc tracking fails
        }
      }
    }

    return {
      success: true,
      message: `Step '${stepName}' marked as complete`,
      progress,
      ...(aaBankStatement ? { bankStatement: aaBankStatement } : {}),
      ...(aaSyncing ? { aaSyncing: true } : {}),
    };
  }

  /**
   * 🔵 STEP 2: Customer Uploads Video Declaration
   * Moves loan from video_declaration_pending (or video_declaration_rejected) → video_declaration_submitted
   */
  async uploadVideoDeclaration(userId, applicationId, videoUrl, options = {}) {
    const application = await db.select(
      TABLES.LOAN_APPLICATIONS, '*',
      'id = ? AND user_id = ?',
      [applicationId, userId]
    );

    if (!application) {
      throw new Error('Application not found');
    }

    if (!videoUrl) {
      throw new Error('Video URL is required');
    }

    const terminalStatuses = [
      APPLICATION_STATUS.REJECTED,
      APPLICATION_STATUS.OFFER_REJECTED,
      APPLICATION_STATUS.CLOSED,
    ];
    if (terminalStatuses.includes(application.application_status)) {
      throw new Error(
        `This application is in a terminal state (${application.application_status.replace(/_/g, ' ')}) and cannot be modified.`
      );
    }

    const customerUploadStatuses = [
      APPLICATION_STATUS.VIDEO_DECLARATION_PENDING,
      APPLICATION_STATUS.VIDEO_DECLARATION_REJECTED,
    ];
    // Staff assist must also advance Offer Sent (customer never clicked Accept + Record).
    const staffAdvanceStatuses = [
      APPLICATION_STATUS.OFFER_SENT,
      APPLICATION_STATUS.OFFER_ACCEPTED,
      APPLICATION_STATUS.VIDEO_DECLARATION_PENDING,
      APPLICATION_STATUS.VIDEO_DECLARATION_REJECTED,
    ];

    if (!options.staffAssist && !customerUploadStatuses.includes(application.application_status)) {
      throw new Error(
        `Cannot upload video declaration. Current status: ${application.application_status}. Must be in 'video_declaration_pending' or 'video_declaration_rejected' state.`
      );
    }

    // Save the video declaration record
    const existingVideo = await db.select(
      TABLES.VIDEO_DECLARATIONS, '*',
      'loan_application_id = ? AND user_id = ? ORDER BY id DESC LIMIT 1',
      [applicationId, userId]
    );

    if (existingVideo) {
      // Update existing record (re-upload after rejection)
      await db.update(TABLES.VIDEO_DECLARATIONS, {
        video_url: videoUrl,
        status: 'submitted',
        rejection_comment: null,
        reviewed_by: null,
        reviewed_at: null,
        uploaded_at: getDbTimestamp()
      }, 'id = ?', [existingVideo.id]);
    } else {
      // Insert new record
      await db.insert(TABLES.VIDEO_DECLARATIONS, {
        loan_application_id: applicationId,
        user_id: userId,
        video_url: videoUrl,
        status: 'submitted',
        uploaded_at: getDbTimestamp()
      });
    }

    // Record Video Submission Event
    const eventQueued = rabbitmqService.publishEvent('VIDEO_SUBMITTED', {
      targetTable: TABLES.LOAN_APPLICATIONS,
      targetId: applicationId,
      userId,
      payload: { videoUrl }
    });

    if (!eventQueued) {
      await eventService.recordEvent({
        eventType: 'VIDEO_SUBMITTED',
        targetTable: TABLES.LOAN_APPLICATIONS,
        targetId: applicationId,
        userId,
        payload: { videoUrl }
      });
    }

    const shouldAdvanceStatus =
      !options.staffAssist || staffAdvanceStatuses.includes(application.application_status);

    const appPatch = {
      video_declaration_url: videoUrl,
      updated_at: getDbTimestamp(),
    };
    if (shouldAdvanceStatus) {
      appPatch.application_status = APPLICATION_STATUS.VIDEO_DECLARATION_SUBMITTED;
      appPatch.customer_status = 'video_declaration_submitted';
      // Staff upload while still Offer Sent = accept offer + submit video in one step
      if (
        options.staffAssist &&
        (application.application_status === APPLICATION_STATUS.OFFER_SENT ||
          application.application_status === APPLICATION_STATUS.OFFER_ACCEPTED ||
          !application.offer_accepted_at)
      ) {
        appPatch.internal_status = 'offer_accepted';
        if (!application.offer_accepted_at) {
          appPatch.offer_accepted_at = getDbTimestamp();
        }
      }
    }

    await db.update(TABLES.LOAN_APPLICATIONS, appPatch, 'id = ?', [applicationId]);

    const resultingStatus = shouldAdvanceStatus
      ? APPLICATION_STATUS.VIDEO_DECLARATION_SUBMITTED
      : application.application_status;

    if (shouldAdvanceStatus) {
      try {
        const statusAuditService = require('../journey/statusAuditService');
        await statusAuditService.logApplicationStatusChange({
          applicationId,
          previousStatus: application.application_status,
          newStatus: APPLICATION_STATUS.VIDEO_DECLARATION_SUBMITTED,
          userId,
          reason: options.staffAssist
            ? 'Staff-assisted video declaration submitted'
            : 'Customer submitted video declaration',
        });
      } catch (auditErr) {
        console.error('[LoanService] video status audit failed:', auditErr.message);
      }
      const opsAllocationService = require('../../../admin/services/allocation/opsAllocationService');
      await opsAllocationService.assignOpsManagerIfUnassigned(applicationId, 0).catch((e) =>
        console.error('[OpsAssign] video submitted:', e.message)
      );
    }

    return {
      success: true,
      status: resultingStatus,
      message: shouldAdvanceStatus
        ? 'Your video declaration has been submitted. Please wait for verification.'
        : 'Video declaration saved. Application status was not changed.',
    };
  }

  /**
   * Get Video Declaration Status for Customer Portal
   * Returns status and rejection comment if rejected
   */
  async getVideoDeclarationStatus(userId, applicationId) {
    const application = await db.select(
      TABLES.LOAN_APPLICATIONS, 'id, application_status, lead_id, loan_account_number',
      'id = ? AND user_id = ?',
      [applicationId, userId]
    );

    if (!application) {
      throw new Error('Application not found');
    }

    const videoDeclaration = await db.select(
      TABLES.VIDEO_DECLARATIONS, '*',
      'loan_application_id = ? AND user_id = ? ORDER BY id DESC LIMIT 1',
      [applicationId, userId]
    );

    return {
      applicationId: application.id,
      leadId: application.lead_id,
      loanAccountNumber: application.loan_account_number || null,
      applicationStatus: application.application_status,
      videoDeclaration: videoDeclaration ? {
        id: videoDeclaration.id,
        status: videoDeclaration.status,
        videoUrl: videoDeclaration.video_url,
        rejectionComment: videoDeclaration.rejection_comment,
        uploadedAt: videoDeclaration.uploaded_at,
        reviewedAt: videoDeclaration.reviewed_at
      } : null,
      // Customer-friendly messages
      message: (() => {
        switch (application.application_status) {
          case APPLICATION_STATUS.VIDEO_DECLARATION_PENDING:
            return 'Please upload your video declaration to proceed.';
          case APPLICATION_STATUS.VIDEO_DECLARATION_SUBMITTED:
          case 'offer_accepted':
            return 'Video submitted! You can now sign the agreement while we review your video.';
          case APPLICATION_STATUS.VIDEO_DECLARATION_REJECTED:
            return `❗ Video Declaration Rejected. Reason: ${videoDeclaration?.rejection_comment || 'Unknown'}. Please re-upload your video declaration.`;
          case APPLICATION_STATUS.ESIGN_PENDING:
            return 'Video verified! Please sign the agreement to move forward.';
          case APPLICATION_STATUS.ESIGN_COMPLETED:
            return 'Agreement signed! Waiting for final verification and admin signature.';
          case APPLICATION_STATUS.MANDATE_PENDING:
            return 'Final verification complete! Disbursement process initiated.';
          case APPLICATION_STATUS.ESIGN_COMPLETED:
            return 'e-Sign completed. Waiting for loan disbursement.';
          case APPLICATION_STATUS.DISBURSED:
            return 'Your loan has been successfully disbursed.';
          default:
            return `Current status: ${application.application_status}`;
        }
      })()
    };
  }

  /**
   * @deprecated Prefer fraudDetectionService.evaluate — kept for callers; device/IP alone never CONFIRMED.
   */
  async checkFraudRisk(userId, applicationId) {
    const fraudDetectionService = require('../../../../services/fraud/fraudDetectionService');
    const result = await fraudDetectionService.evaluate({
      userId,
      loanApplicationId: applicationId,
      stage: 'submit',
      context: {},
    });
    return {
      isFraud: Boolean(result.isFraud),
      reason: result.reason,
      band: result.band,
      decision: result.decision,
      riskScore: result.riskScore,
    };
  }

  /**
   * Get Re-application Data for Returning Users
   * Returns previous profile + bank details for prefilling
   */
  async getReapplicationData(userId, existingProfile = null) {
    // Consolidated: single query for both previous + closed counts (was 2 separate queries)
    const loanCounts = await db.query(`
      SELECT
        SUM(CASE WHEN application_status IN ('closed','rejected','cancelled','offer_rejected') THEN 1 ELSE 0 END) AS previous_count,
        SUM(CASE WHEN application_status = 'closed' THEN 1 ELSE 0 END) AS closed_count
      FROM ${TABLES.LOAN_APPLICATIONS} WHERE user_id = ?
    `, [userId]);
    const previousLoansCount = Number(loanCounts?.previous_count || 0);
    const isReturningUser = previousLoansCount > 0;

    if (!isReturningUser) {
      return { isReturningUser: false };
    }

    const closedLoansCount = Number(loanCounts?.closed_count || 0);

    const [profile, bankDetails, references, residenceProofs, selfieExists, ekycExists, lastClosedLoan] = await Promise.all([
      existingProfile ? Promise.resolve(existingProfile) : db.select(TABLES.USER_PROFILES, PROFILE_DASHBOARD_COLUMNS, 'user_id = ?', [userId]),
      db.select(TABLES.DISBURSAL_BANK_DETAILS, BANK_DASHBOARD_COLUMNS, 'user_id = ? AND is_primary = 1', [userId]),
      db.selectAll(TABLES.REFERENCE_DETAILS, 'reference_type, reference_name, reference_mobile, relationship', 'user_id = ?', [userId], 'ORDER BY created_at DESC LIMIT 2'),
      db.selectAll(TABLES.RESIDENCE_PROOFS, 'id, document_type, document_url, file_format, verification_status', 'user_id = ? AND (verification_status != ? OR verification_status IS NULL)', [userId, 'rejected'], 'ORDER BY created_at DESC LIMIT 6'),
      db.select('tbl_selfie_uploads', 'id, selfie_url', 'user_id = ? ORDER BY id DESC LIMIT 1', [userId]),
      db.select('tbl_ekyc_verifications', 'id, verification_status, aadhaar_number_masked', 'user_id = ?', [userId]),
      db.select(
        TABLES.LOAN_APPLICATIONS,
        'id, lead_id, loan_account_number, approved_amount, principal_amount, application_status, closed_at, disbursed_at',
        'user_id = ? AND application_status = ? ORDER BY id DESC LIMIT 1',
        [userId, APPLICATION_STATUS.CLOSED]
      ),
    ]);

    return {
      isReturningUser: true,
      previousLoansCount: previousLoansCount,
      closedLoansCount: Number(closedLoansCount || 0),
      lastClosedLoan: lastClosedLoan
        ? {
            leadId: lastClosedLoan.lead_id,
            loanAccountNumber: lastClosedLoan.loan_account_number || null,
            amount: lastClosedLoan.approved_amount || lastClosedLoan.principal_amount,
            closedAt: lastClosedLoan.closed_at,
            disbursedAt: lastClosedLoan.disbursed_at,
          }
        : null,
      previousProfile: profile ? {
        fullName: profile.full_name,
        pancard: profile.pancard,
        dob: profile.dob,
        gender: profile.gender,
        personalEmail: profile.personal_email,
        mobile: profile.mobile,
        employmentType: profile.employment_type,
        companyName: profile.company_name,
        companyType: profile.company_type,
        currentJobJoiningDate: profile.current_job_joining_date,
        workExpYears: profile.total_work_experience_months ? Math.floor(profile.total_work_experience_months / 12).toString() : '',
        workExpMonths: profile.total_work_experience_months ? (profile.total_work_experience_months % 12).toString() : '',
        nextSalaryDate: profile.next_salary_date,
        netMonthlyIncome: profile.net_monthly_income,
        pincode: profile.pincode,
        state: profile.state,
        city: profile.city,
        currentAddress: profile.current_address,
        maxLoanAmount: profile.max_loan_amount,
        personalEmailVerified: profile.personal_email_verified === 1
      } : null,
      previousBankDetails: bankDetails ? {
        accountHolderName: bankDetails.account_holder_name,
        accountNumber: bankDetails.account_number,
        ifscCode: bankDetails.ifsc_code,
        bankName: bankDetails.bank_name,
        accountType: bankDetails.account_type || 'savings',
        upiId: bankDetails.upi_id
      } : null,
      previousReferences: references.length > 0 ? references.map(r => ({
        name: r.reference_name,
        mobile: r.reference_mobile,
        relationship: r.relationship,
        type: r.reference_type
      })) : null,
      previousResidenceProofs: residenceProofs.length > 0 ? residenceProofs.map(r => ({
        id: r.id,
        document_type: r.document_type,
        document_url: r.document_url,
        cloudinary_public_id: r.cloudinary_public_id,
        file_format: r.file_format,
        verification_status: r.verification_status
      })) : null,
      hasPreviousSelfie: !!selfieExists,
      previousSelfieUrl: selfieExists?.selfie_url || null,
      previousSelfieDisplayUrl: selfieExists?.selfie_url
        ? resolveDisplayUrl(selfieExists.selfie_url, { category: 'selfies' })
        : null,
      hasPreviousEkyc: !!(ekycExists && ekycExists.verification_status === 'verified'),
      previousAadhaar: ekycExists?.aadhaar_number_masked || null
    };
  }
}

const loanService = new LoanService();
loanService.autoCompleteReturningUserSteps = autoCompleteReturningUserSteps;
loanService.updateApplicationStep = updateApplicationStep;

async function getProgressForUser(userId, applicationId = null) {
  const progressAppId = applicationId || (await hasActiveApplication(userId))?.id || null;
  return loanService.getProgressStepsOnly(userId, progressAppId);
}

module.exports = loanService;
module.exports.autoCompleteReturningUserSteps = autoCompleteReturningUserSteps;
module.exports.updateApplicationStep = updateApplicationStep;
module.exports.carryForwardVerifiedEkyc = carryForwardVerifiedEkyc;
module.exports.hasVerifiedEkycOnFile = hasVerifiedEkycOnFile;
module.exports.getProgressForUser = getProgressForUser;
module.exports.TABLES = TABLES;
module.exports.APPLICATION_STATUS = APPLICATION_STATUS;
module.exports.STEP_STATUS = STEP_STATUS;
