const db = require('../../../../config/database');
const moment = require('moment');
const crypto = require('crypto');
const TABLES = require('../../../../config/tables');
const helpers = require('../../../../utils/common/helpers');
const loanTerms = require('../../../../config/loanTermsDefaults');
const rabbitmqService = require('../../../../services/infra/rabbitmqService');
const notificationService = require('../../../../services/notification/notificationService');
const { MESSAGE_TYPES } = require('../../../../config/queues');
const {
  getFeeAmountFromItems,
  sanitizeCustomerFeeBreakdown: sanitizeFeeBreakdown,
} = require('../../../../utils/loan/feeBreakdownUtils');
const { assignLoanAccountNumber, publicLoanRef } = require('../../../../utils/identity/customerIdentity');
const { calendarDaysBetween, indiaTodayISO, ensureNotSunday } = require('../../../../utils/date/indiaCalendar');

function feePercentProvided(feeBreakdown, code) {
  if (!feeBreakdown || typeof feeBreakdown !== 'object') return false;
  const raw = feeBreakdown[code];
  if (raw == null || raw === '') return false;
  const value = typeof raw === 'object'
    ? Number(raw.value ?? raw.default_value ?? raw.fee_percent)
    : Number(raw);
  return Number.isFinite(value);
}

const OFFER_VIEW_STATUSES = [
  'offer_sent', 'pending_offer',
  'video_declaration_pending', 'video_declaration_submitted', 'video_declaration_rejected',
  'esign_pending', 'esign_completed', 'mandate_pending', 'payment_pending', 'disbursed'
];

const LOAN_OFFER_COLUMNS =
  'id, user_id, lead_id, loan_account_number, application_status, customer_status, internal_status, product_id, ' +
  'principal_amount, approved_amount, tenure_days, applied_interest_rate_daily, ' +
  'total_repayment_amount, total_deductions, disbursement_amount, fee_breakdown, due_date, ' +
  'offer_sent_at, offer_accepted_at, video_declaration_url';

const PROFILE_OFFER_COLUMNS =
  'user_id, full_name, next_salary_date, current_address, address, city, state, pincode';

const MAX_REVISION_REQUESTS = 2;
const REVISION_REQUESTED_STATUS = 'offer_revision_requested';
const REVISION_COLUMNS =
  'id, loan_application_id, user_id, requested_amount, requested_tenure_days, requested_repayment_date, ' +
  'customer_note, offer_snapshot, status, resolved_by, resolved_at, created_at';

function formatRevisionRow(row) {
  if (!row) return null;
  let snapshot = row.offer_snapshot;
  if (typeof snapshot === 'string') {
    try {
      snapshot = JSON.parse(snapshot);
    } catch {
      snapshot = null;
    }
  }
  return {
    id: row.id,
    requestedAmount: row.requested_amount != null ? Number(row.requested_amount) : null,
    requestedTenureDays: row.requested_tenure_days != null ? Number(row.requested_tenure_days) : null,
    requestedRepaymentDate: row.requested_repayment_date
      ? moment.utc(row.requested_repayment_date).format('YYYY-MM-DD')
      : null,
    customerNote: row.customer_note || null,
    offerSnapshot: snapshot || null,
    status: row.status,
    resolvedBy: row.resolved_by || null,
    resolvedAt: row.resolved_at || null,
    createdAt: row.created_at,
  };
}

async function loadRevisionRows(applicationId) {
  return db.selectAll(
    TABLES.OFFER_REVISION_REQUESTS,
    REVISION_COLUMNS,
    'loan_application_id = ?',
    [applicationId],
    'ORDER BY id DESC'
  );
}

/**
 * Adds product limits and revision-request state to a customer offer view.
 * Falls back to the plain view if the revision table is not migrated yet.
 */
async function attachRevisionInfo(view, application) {
  if (!view || !application?.id) return view;
  try {
    const [rows, appRow] = await Promise.all([
      loadRevisionRows(application.id),
      application.product_id !== undefined
        ? application
        : db.select(TABLES.LOAN_APPLICATIONS, 'product_id', 'id = ?', [application.id]),
    ]);
    const list = Array.isArray(rows) ? rows : [];
    const pending = list.find((r) => r.status === 'pending') || null;
    const used = list.length;
    const remaining = Math.max(0, MAX_REVISION_REQUESTS - used);

    const terms = loanTerms.getLoanTerms();
    const productLimits = {
      minAmount: Number(terms.amount_min),
      maxAmount: Number(terms.amount_max),
      minTenureDays: Number(terms.tenure_min_days),
      maxTenureDays: Number(terms.tenure_max_days),
    };

    const offerOpen = view.canAccept || !!pending;
    return {
      ...view,
      productLimits,
      revision: {
        maxRequests: MAX_REVISION_REQUESTS,
        used,
        remaining,
        pending: formatRevisionRow(pending),
      },
      canAccept: view.canAccept && !pending,
      canRequestRevision: offerOpen && !pending && remaining > 0,
    };
  } catch (e) {
    console.error('[Offer] revision info unavailable:', e.message);
    return view;
  }
}

function sanitizeCustomerFeeBreakdown(raw, principal = 0) {
  return sanitizeFeeBreakdown(raw, principal);
}

function buildCustomerOfferView(application, profile) {
  if (!application) return null;

  const principal = Number(application.approved_amount || application.principal_amount || 0);
  const loanRef = publicLoanRef(application);

  return {
    applicationId: application.id,
    leadId: application.lead_id || null,
    loanAccountNumber: application.loan_account_number || null,
    applicationNumber: loanRef,
    approvedAmount: application.approved_amount,
    disbursementAmount: application.disbursement_amount,
    totalRepayment: application.total_repayment_amount,
    tenureDays: application.tenure_days,
    interestRateDaily: application.applied_interest_rate_daily,
    totalDeductions: application.total_deductions,
    feeBreakdown: sanitizeCustomerFeeBreakdown(application.fee_breakdown, principal, {
      total_deductions: application.total_deductions,
      disbursement_amount: application.disbursement_amount,
      total_repayment_amount: application.total_repayment_amount,
    }),
    nextSalaryDate: profile?.next_salary_date || null,
    fullName: profile?.full_name || null,
    currentAddress: [
      profile?.current_address || profile?.address,
      profile?.city,
      profile?.state,
      profile?.pincode
    ].filter(Boolean).join(', '),
    repaymentDate: application.due_date
      ? moment.utc(application.due_date).format('YYYY-MM-DD')
      : helpers.istNow().add(application.tenure_days || 0, 'days').format('YYYY-MM-DD'),
    offerSentAt: application.offer_sent_at,
    status: application.customer_status || application.application_status,
    canAccept:
      application.customer_status !== REVISION_REQUESTED_STATUS &&
      (application.customer_status === 'pending_offer' ||
        application.internal_status === 'offer_sent' ||
        application.application_status === 'offer_sent')
  };
}

// ==========================================
// OFFER SERVICE
// ==========================================

class OfferService {
  /**
   * Generate and send offer to customer
   * Called by admin after approval
   */
  async sendOffer(applicationId, offerData, adminId, roleCode = null) {
    const {
      product_id,
      approved_amount,
      tenure_days,
      interest_rate_daily,
      fee_breakdown,
      admin_remarks
    } = offerData;

    // Get application and user details (parallel after application id is known)
    const application = await db.select(
      TABLES.LOAN_APPLICATIONS,
      'id, user_id, lead_id, loan_account_number, application_status, product_id, principal_amount, approved_amount, recommended_loan_amount, tenure_days',
      'id = ?',
      [applicationId]
    );
    if (!application) {
      throw new Error('Application not found');
    }

    const { assertCanSendOffer } = require('../../../admin/services/workflow/loanWorkflowGateService');
    assertCanSendOffer(application, roleCode);

    // F3: refuse offer send while fraud hold / uncleared HIGH assessment is open
    const fraudDetectionService = require('../../../../services/fraud/fraudDetectionService');
    await fraudDetectionService.assertNoOpenFraudHold(applicationId);
    await fraudDetectionService.evaluate({
      userId: application.user_id,
      loanApplicationId: applicationId,
      stage: 'offer',
      context: {},
    }).then(async (result) => {
      if (result.isHold || result.isBlock) {
        await fraudDetectionService.assertNoOpenFraudHold(applicationId);
      }
    });

    let camParticularsPromise = null;
    const loadCamParticulars = () => {
      if (!camParticularsPromise) {
        camParticularsPromise = (async () => {
          try {
            const camService = require('../../../admin/services/cam/camService');
            const cam = await camService.getCam(applicationId);
            return cam?.particulars || {};
          } catch (e) {
            console.error('[Offer] CAM lookup failed:', e.message);
            return {};
          }
        })();
      }
      return camParticularsPromise;
    };

    const alreadySanctioned = ['approved', 'offer_sent', 'offer_rejected'].includes(
      String(application.application_status || '').toLowerCase()
    );
    const { assertStaffDecisionGates } = require('../../../bre/service/breStaffTrigger');
    const userId = application.user_id;
    // Independent reads: gates + customer rows (terms from CAM / loanTermsDefaults — no product catalog)
    const [, user, profile, rewards] = await Promise.all([
      assertStaffDecisionGates(userId, applicationId, roleCode, {
        skipBreAndCreditReject: alreadySanctioned,
      }),
      db.select(TABLES.USERS, 'id, email', 'id = ?', [userId]),
      db.select(TABLES.USER_PROFILES, 'full_name, personal_email, next_salary_date', 'user_id = ?', [userId]),
      db.selectAll('tbl_referrals', 'id, discount_amount', 'referrer_id = ? AND status = ? AND is_used = 0', [userId, 'rewarded']),
    ]);

    let resolvedAmount = Number(approved_amount);
    if (!Number.isFinite(resolvedAmount) || resolvedAmount <= 0) {
      // Prefer CAM recommended, then sanctioned / recommended / applied principal
      const { toNum } = require('../../../admin/services/cam/camCalculationEngine');
      const camRecommended = toNum((await loadCamParticulars()).loan_recommended);
      const candidates = [
        camRecommended,
        application.approved_amount,
        application.recommended_loan_amount,
        application.principal_amount,
      ];
      for (const c of candidates) {
        const n = Number(c);
        if (Number.isFinite(n) && n > 0) {
          resolvedAmount = n;
          break;
        }
      }
    }
    if (!Number.isFinite(resolvedAmount) || resolvedAmount <= 0) {
      throw new Error('Approved amount must be greater than zero');
    }

    // Use approved tenure from admin; fall back to the CAM tenure, then the saved application tenure
    let adjustedTenure = parseInt(tenure_days, 10);
    if (!Number.isFinite(adjustedTenure) || adjustedTenure <= 0) {
      const { toNum } = require('../../../admin/services/cam/camCalculationEngine');
      const camTenure = toNum((await loadCamParticulars()).tenure_days);
      const candidates = [camTenure, application.tenure_days];
      adjustedTenure = null;
      for (const c of candidates) {
        const n = Math.round(Number(c));
        if (Number.isFinite(n) && n > 0) {
          adjustedTenure = n;
          break;
        }
      }
      if (adjustedTenure == null) {
        throw new Error('Tenure (days) must be greater than zero');
      }
    }

    // Fee % from decision form, then CAM, then CAM policy defaults. Inert product_id kept for history.
    const terms = loanTerms.getLoanTerms();
    const productId = loanTerms.INERT_PRODUCT_ID;
    const product = loanTerms.asLegacyProductShape(terms);
    let fees;
    const { toNum } = require('../../../admin/services/cam/camCalculationEngine');
    let feeInput = fee_breakdown && typeof fee_breakdown === 'object' ? { ...fee_breakdown } : {};
    if (!feePercentProvided(feeInput, 'process_fee') && !feePercentProvided(feeInput, 'processing_fee')) {
      const camFee = toNum((await loadCamParticulars()).admin_fee_pct);
      if (camFee != null) feeInput.process_fee = camFee;
    }

    const validated = loanTerms.validateAndNormalizeFees(feeInput);
    fees = validated.fees;

    const camRoi = toNum((await loadCamParticulars()).roi_pct);
    const rateDaily = parseFloat(
      interest_rate_daily ||
        (camRoi != null ? camRoi : null) ||
        application.applied_interest_rate_daily ||
        terms.roi_pct_daily
    );

    loanTerms.validateLoanParams(
      resolvedAmount,
      parseInt(adjustedTenure, 10),
      rateDaily
    );

    // Referral discount on processing fee
    let totalDiscount = 0;
    if (rewards && rewards.length > 0) {
      totalDiscount = rewards.reduce((sum, r) => sum + parseFloat(r.discount_amount), 0);

      // Apply discount to processing fee (ensure it doesn't go below 0)
      if (typeof fees.processing_fee === 'number') {
        const principal = resolvedAmount;
        if (principal > 0) {
          const discountPercent = (totalDiscount / principal) * 100;
          fees.processing_fee = Math.max(0, fees.processing_fee - discountPercent);
        }
      } else if (typeof fees.process_fee === 'number') {
        const principal = resolvedAmount;
        if (principal > 0) {
          const discountPercent = (totalDiscount / principal) * 100;
          fees.process_fee = Math.max(0, fees.process_fee - discountPercent);
        }
      }

      // Mark rewards as used
      const rewardIds = rewards.map(r => r.id);
      await db.query(`UPDATE tbl_referrals SET is_used = 1, status = 'rewarded' WHERE id IN (${rewardIds.map(() => '?').join(',')})`, rewardIds);
    }

    // Calculate loan details
    const calculation = loanTerms.calculateLoanDetails(
      resolvedAmount,
      parseInt(adjustedTenure, 10),
      rateDaily,
      fees
    );

    // Generate unique offer token for tracking
    const offerToken = crypto.randomBytes(16).toString('hex');

    // Extract processing fee percent
    let processingFeePercent = 0;
    if (typeof fees.processing_fee === 'number') {
      processingFeePercent = fees.processing_fee;
    } else if (typeof fees.process_fee === 'number') {
      processingFeePercent = fees.process_fee;
    }

    // Ensure loan account number exists before offer is sent (issued at underwriter approval)
    const loanAccountNumber = application.loan_account_number
      || await assignLoanAccountNumber(applicationId).catch((e) => {
        console.error('[LAN] sendOffer:', e.message);
        return null;
      });

    // Tenure may bump by 1 if repayment_date was shifted off Sunday
    const offerTenureDays = Number(calculation.tenure_days) || parseInt(adjustedTenure, 10);

    // Update application with offer details
    await db.update(TABLES.LOAN_APPLICATIONS, {
      product_id: productId,
      approved_amount: resolvedAmount,
      tenure_days: offerTenureDays,
      applied_interest_rate_daily: rateDaily,
      processing_fee_percent: processingFeePercent,
      total_repayment_amount: calculation.total_repayment,
      total_deductions: calculation.total_deductions,
      disbursement_amount: calculation.disbursement_amount,
      fee_breakdown: JSON.stringify({
        ...fees,
        _calculated: {
          principal_amount: resolvedAmount,
          tenure_days: offerTenureDays,
          fee_details: calculation.fee_breakdown,
          fee_breakdown: calculation.fee_breakdown,
          total_fees: calculation.total_fees,
          gst_on_fees: calculation.gst_on_fees,
          total_deductions: calculation.total_deductions,
          disbursement_amount: calculation.disbursement_amount,
          interest_amount: calculation.interest_amount,
          total_repayment: calculation.total_repayment,
          product_id: productId,
          product_name: product.product_name,
          product_code: product.product_code
        }
      }),
      application_status: 'offer_sent',
      customer_status: 'pending_offer',
      internal_status: 'offer_sent',
      offer_sent_at: helpers.getDbTimestamp(),
      rejection_reason: null,
      // New terms need a fresh video; earlier uploads stay in tbl_video_declarations
      video_declaration_url: null,
      offer_token: offerToken,
      due_date: calculation.repayment_date,
      admin_remarks: admin_remarks || null,
      locked_by: null,
      locked_at: null,
      updated_at: helpers.getDbTimestamp()
    }, 'id = ?', [applicationId]);

    await db.update(TABLES.OFFER_REVISION_REQUESTS, {
      status: 'resolved',
      resolved_by: adminId || null,
      resolved_at: helpers.getDbTimestamp(),
    }, 'loan_application_id = ? AND status = ?', [applicationId, 'pending']).catch((e) => {
      console.error('[Offer] resolve revision requests:', e.message);
      return null;
    });

    try {
      const camService = require('../../../admin/services/cam/camService');
      await camService.syncCamFromLoanTerms(applicationId, {
        approvedAmount: resolvedAmount,
        tenureDays: adjustedTenure,
        roiPct: rateDaily,
        adminFeePct: processingFeePercent,
      }, adminId);
    } catch (camSyncErr) {
      console.warn('[Offer] CAM sync error on sendOffer:', camSyncErr.message);
    }

    const statusAuditService = require('../journey/statusAuditService');
    await statusAuditService.logApplicationStatusChange({
      applicationId,
      previousStatus: application.application_status,
      newStatus: 'offer_sent',
      adminId,
      userId: application.user_id,
      reason: admin_remarks || 'Offer sent',
    });

    // Send email notification
    const recipientEmail = user?.email || profile?.personal_email;

    const feeLineItems = calculation.fee_breakdown || [];
    const findFee = (codes) => getFeeAmountFromItems(feeLineItems, codes);

    const emailData = {
      userName: profile?.full_name || user?.email?.split('@')[0] || 'Customer',
      userEmail: recipientEmail,
      applicationNumber: publicLoanRef(application) || loanAccountNumber,
      loanAccountNumber: loanAccountNumber || null,
      approvedAmount: resolvedAmount,
      disbursementAmount: calculation.disbursement_amount,
      totalRepayment: calculation.total_repayment,
      tenureDays: adjustedTenure,
      interestRate: rateDaily,
      totalInterest: calculation.interest_amount,
      totalDeductions: calculation.total_deductions,
      repaymentDate: calculation.repayment_date,
      nextSalaryDate: profile?.next_salary_date,
      offerToken: offerToken,
      processingFee: findFee(['process_fee', 'processing_fee']),
      platformFee: findFee(['platform_fee']),
      kycVerificationFee: findFee(['verification_charges', 'kyc_fee', 'kyc_verification_fee']),
      convenienceCharges: findFee(['convenience_charges', 'onboarding_fee', 'on_boarding_fee']),
      gst: calculation.gst_on_fees,
      productName: product.product_name
    };

    if (recipientEmail) {
      const loanDetails = {
        processingFee: emailData.processingFee,
        platformFee: emailData.platformFee,
        kycVerificationFee: emailData.kycVerificationFee,
        convenienceCharges: emailData.convenienceCharges,
        gst: calculation.gst_on_fees,
        totalFees: calculation.total_fees,
        totalDeductible: calculation.total_deductions,
        netDisbursedAmount: calculation.disbursement_amount,
        dailyInterestRate: interest_rate_daily || product.default_interest_rate_daily,
        tenorDays: adjustedTenure,
        totalRepayable: calculation.total_repayment,
        repaymentDate: calculation.repayment_date
      };

      // Always queue email — never block the HTTP response (dev sync email caused 8s+ delays)
      rabbitmqService.publishNotification(MESSAGE_TYPES.OFFER_EMAIL, emailData);
    }

    return {
      applicationId,
      user_id: userId,
      application_status: 'offer_sent',
      message: 'Offer sent successfully',
      summary: {
        approved_amount: resolvedAmount,
        tenure_days: adjustedTenure,
        total_repayment: calculation.total_repayment,
        disbursement_amount: calculation.disbursement_amount,
        repayment_date: calculation.repayment_date
      }
    };
  }

  buildCustomerOfferView(application, profile) {
    return buildCustomerOfferView(application, profile);
  }

  /**
   * Get offer details for customer view
   */
  async getOfferDetails(applicationId, userId, userRole) {
    let where = 'id = ?';
    let params = [applicationId];

    const isAdmin = ['super_admin', 'admin', 'underwriter', 'manager', 'operations_manager'].includes(userRole);
    if (!isAdmin) {
      where += ' AND user_id = ?';
      params.push(userId);
    }

    const application = await db.select(TABLES.LOAN_APPLICATIONS, LOAN_OFFER_COLUMNS, where, params);
    if (!application) {
      throw new Error('Application not found');
    }

    if (
      !OFFER_VIEW_STATUSES.includes(application.customer_status) &&
      !OFFER_VIEW_STATUSES.includes(application.application_status)
    ) {
      throw new Error('No pending offer for this application');
    }

    const profile = await db.select(
      TABLES.USER_PROFILES,
      PROFILE_OFFER_COLUMNS,
      'user_id = ?',
      [application.user_id]
    );

    return attachRevisionInfo(buildCustomerOfferView(application, profile), application);
  }

  /**
   * Customer asks the team to change the offered amount and/or tenure.
   * Offer stays 'offer_sent'; accept is blocked until staff re-send the offer.
   */
  async requestRevision(applicationId, userId, payload = {}) {
    const application = await db.select(
      TABLES.LOAN_APPLICATIONS,
      'id, user_id, product_id, application_status, customer_status, internal_status, approved_amount, ' +
      'principal_amount, tenure_days, applied_interest_rate_daily, total_repayment_amount, disbursement_amount, due_date',
      'id = ? AND user_id = ?',
      [applicationId, userId]
    );
    if (!application) {
      throw new Error('Application not found');
    }
    if (String(application.application_status || '').toLowerCase() !== 'offer_sent') {
      throw new Error('This offer can no longer be changed');
    }

    const rows = await loadRevisionRows(applicationId);
    const list = Array.isArray(rows) ? rows : [];
    if (list.some((r) => r.status === 'pending')) {
      throw new Error('Your earlier change request is still being reviewed');
    }
    if (list.length >= MAX_REVISION_REQUESTS) {
      throw new Error(
        `You have used all ${MAX_REVISION_REQUESTS} change requests. Please accept or decline this offer.`
      );
    }

    const currentAmount = Number(application.approved_amount || application.principal_amount || 0);
    const currentTenure = Number(application.tenure_days || 0);

    let requestedAmount = payload.requested_amount;
    requestedAmount =
      requestedAmount === undefined || requestedAmount === null || requestedAmount === ''
        ? null
        : Math.round(Number(requestedAmount));
    if (requestedAmount != null && (!Number.isFinite(requestedAmount) || requestedAmount <= 0)) {
      throw new Error('Enter a valid loan amount');
    }

    let requestedTenure = null;
    let requestedRepaymentDate = null;
    if (payload.requested_repayment_date) {
      const date = moment.utc(String(payload.requested_repayment_date), 'YYYY-MM-DD', true);
      if (!date.isValid()) {
        throw new Error('Enter a valid repayment date');
      }
      requestedRepaymentDate = ensureNotSunday(date.format('YYYY-MM-DD'));
      requestedTenure = calendarDaysBetween(indiaTodayISO(), requestedRepaymentDate);
    } else if (
      payload.requested_tenure_days !== undefined &&
      payload.requested_tenure_days !== null &&
      payload.requested_tenure_days !== ''
    ) {
      requestedTenure = Math.round(Number(payload.requested_tenure_days));
    }
    if (requestedTenure != null && (!Number.isFinite(requestedTenure) || requestedTenure <= 0)) {
      throw new Error('Tenure must be at least 1 day');
    }

    const note = String(payload.customer_note || '').trim().slice(0, 500) || null;

    const amountChanged = requestedAmount != null && requestedAmount !== currentAmount;
    const tenureChanged = requestedTenure != null && requestedTenure !== currentTenure;
    if (!amountChanged && !tenureChanged && !note) {
      throw new Error('Change the amount or tenure, or add a note for our team');
    }

    if (amountChanged || tenureChanged) {
      const terms = loanTerms.getLoanTerms();
      loanTerms.validateLoanParams(
        requestedAmount != null ? requestedAmount : currentAmount,
        requestedTenure != null ? requestedTenure : currentTenure,
        Number(application.applied_interest_rate_daily || terms.roi_pct_daily)
      );
    }

    const offerSnapshot = {
      approved_amount: currentAmount,
      tenure_days: currentTenure,
      interest_rate_daily: application.applied_interest_rate_daily,
      total_repayment_amount: application.total_repayment_amount,
      disbursement_amount: application.disbursement_amount,
      repayment_date: application.due_date ? moment.utc(application.due_date).format('YYYY-MM-DD') : null,
    };

    await db.insert(TABLES.OFFER_REVISION_REQUESTS, {
      loan_application_id: applicationId,
      user_id: userId,
      requested_amount: requestedAmount,
      requested_tenure_days: requestedTenure,
      requested_repayment_date: requestedRepaymentDate,
      customer_note: note,
      offer_snapshot: JSON.stringify(offerSnapshot),
      status: 'pending',
      created_at: helpers.getDbTimestamp(),
    });

    await db.update(TABLES.LOAN_APPLICATIONS, {
      customer_status: REVISION_REQUESTED_STATUS,
      internal_status: REVISION_REQUESTED_STATUS,
      updated_at: helpers.getDbTimestamp(),
    }, 'id = ?', [applicationId]);

    const parts = [];
    if (amountChanged) parts.push(`amount ₹${currentAmount} → ₹${requestedAmount}`);
    if (tenureChanged) parts.push(`tenure ${currentTenure}d → ${requestedTenure}d`);
    if (note) parts.push(`note: ${note}`);
    const statusAuditService = require('../journey/statusAuditService');
    await statusAuditService.logApplicationStatusChange({
      applicationId,
      previousStatus: application.application_status,
      newStatus: REVISION_REQUESTED_STATUS,
      userId,
      reason: `Customer requested offer revision (${parts.join('; ')})`,
    });

    const remaining = Math.max(0, MAX_REVISION_REQUESTS - (list.length + 1));
    return {
      success: true,
      message: 'Your change request has been sent. Our team will review it and send you an updated offer.',
      remaining,
    };
  }

  /**
   * Revision requests for staff (newest first).
   */
  async getRevisionRequests(applicationId) {
    const rows = await loadRevisionRows(applicationId);
    const list = (Array.isArray(rows) ? rows : []).map(formatRevisionRow);
    return {
      maxRequests: MAX_REVISION_REQUESTS,
      used: list.length,
      remaining: Math.max(0, MAX_REVISION_REQUESTS - list.length),
      pending: list.find((r) => r.status === 'pending') || null,
      requests: list,
    };
  }

  /**
   * Accept offer - moves to video declaration pending or submitted
   */
  async acceptOffer(applicationId, userId, videoDeclarationUrl) {
    const application = await db.select(
      TABLES.LOAN_APPLICATIONS,
      'id, user_id, lead_id, loan_account_number, application_status, customer_status, approved_amount, disbursement_amount',
      'id = ? AND user_id = ?',
      [applicationId, userId]
    );

    if (!application) {
      throw new Error('Application not found');
    }
    if (application.customer_status === REVISION_REQUESTED_STATUS) {
      throw new Error('Your change request is being reviewed. You can accept once the updated offer is sent.');
    }

    // Determine status based on whether video is provided
    const hasVideo = !!videoDeclarationUrl;
    const nextStatus = hasVideo ? 'video_declaration_submitted' : 'video_declaration_pending';

    // Update application status
    await db.update(TABLES.LOAN_APPLICATIONS, {
      application_status: nextStatus,
      customer_status: nextStatus,
      internal_status: 'offer_accepted',
      offer_accepted_at: helpers.getDbTimestamp(),
      video_declaration_url: videoDeclarationUrl || null,
      locked_by: null,
      locked_at: null,
      updated_at: helpers.getDbTimestamp()
    }, 'id = ?', [applicationId]);

    // Also insert into video declarations table if provided
    if (hasVideo) {
      await db.insert(TABLES.VIDEO_DECLARATIONS, {
        loan_application_id: applicationId,
        user_id: userId,
        video_url: videoDeclarationUrl,
        status: 'submitted',
        uploaded_at: helpers.getDbTimestamp()
      });
    }

    const statusAuditService = require('../journey/statusAuditService');
    await statusAuditService.logApplicationStatusChange({
      applicationId,
      previousStatus: application.application_status,
      newStatus: nextStatus,
      userId,
      reason: 'Customer accepted offer' + (hasVideo ? ' with video' : ''),
    });

    const opsAllocationService = require('../../../admin/services/allocation/opsAllocationService');
    await opsAllocationService.assignOpsManagerIfUnassigned(applicationId, 0).catch((e) =>
      console.error('[OpsAssign] offer accepted:', e.message)
    );

    const [user, profile] = await Promise.all([
      db.select(TABLES.USERS, 'email', 'id = ?', [userId]),
      db.select(TABLES.USER_PROFILES, 'full_name, personal_email', 'user_id = ?', [userId])
    ]);
    const recipientEmail = user?.email || profile?.personal_email;
    const loanRef = publicLoanRef(application);

    if (recipientEmail) {
      const queued = rabbitmqService.publishNotification(MESSAGE_TYPES.OFFER_ACCEPTED, {
        _useOfferService: true,
        userName: profile?.full_name || user?.email?.split('@')[0],
        userEmail: recipientEmail,
        applicationNumber: loanRef,
        approvedAmount: application.approved_amount,
        disbursementAmount: application.disbursement_amount
      });
      if (!queued) {
        await notificationService.sendOfferAcceptedEmail(
          recipientEmail,
          profile?.full_name || 'Customer',
          loanRef
        );
      }
    }

    return {
      success: true,
      message: hasVideo
        ? 'Video submitted successfully. Our team will verify it shortly.'
        : 'Offer accepted. Please complete your video declaration.',
      nextStep: hasVideo ? 'awaiting_video_review' : 'video_declaration',
      application_status: nextStatus,
      video_declaration_url: videoDeclarationUrl || null
    };
  }

  /**
   * Reject offer
   */
  async rejectOffer(applicationId, userId, rejectionReason) {
    const application = await db.select(
      TABLES.LOAN_APPLICATIONS,
      'id, user_id, lead_id, loan_account_number, application_status, approved_amount, disbursement_amount',
      'id = ? AND user_id = ?',
      [applicationId, userId]
    );

    if (!application) {
      throw new Error('Application not found');
    }

    await db.update(TABLES.LOAN_APPLICATIONS, {
      application_status: 'offer_rejected',
      customer_status: 'offer_rejected',
      internal_status: 'offer_rejected',
      rejection_reason: rejectionReason || 'Customer declined the offer',
      locked_by: null,
      locked_at: null,
      updated_at: helpers.getDbTimestamp()
    }, 'id = ?', [applicationId]);

    const statusAuditService = require('../journey/statusAuditService');
    await statusAuditService.logApplicationStatusChange({
      applicationId,
      previousStatus: application.application_status,
      newStatus: 'offer_rejected',
      userId,
      reason: rejectionReason || 'Customer declined the offer',
    });

    return {
      success: true,
      message: 'Offer rejected. You can apply for a new loan anytime.'
    };
  }
}

module.exports = new OfferService();
module.exports.feePercentProvided = feePercentProvided;
module.exports.buildCustomerOfferView = buildCustomerOfferView;
module.exports.attachRevisionInfo = attachRevisionInfo;
module.exports.MAX_REVISION_REQUESTS = MAX_REVISION_REQUESTS;
module.exports.OFFER_VIEW_STATUSES = OFFER_VIEW_STATUSES;
module.exports.sanitizeCustomerFeeBreakdown = sanitizeCustomerFeeBreakdown;
