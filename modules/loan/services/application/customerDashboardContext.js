const { APPLICATION_STATUS } = require('../../../../config/constants');
const { publicLoanRef } = require('../../../../utils/identity/customerIdentity');

const OFFER_POST_SUBMIT_STATUSES = [
  'offer_sent',
  'pending_offer',
  'approved',
  'offer_accepted',
  'video_declaration_pending',
  'video_declaration_submitted',
  'video_declaration_rejected',
  'esign_pending',
  'esign_completed',
  'mandate_pending',
  'payment_pending',
];

const UNDER_REVIEW_STATUSES = [
  APPLICATION_STATUS.SUBMITTED,
  APPLICATION_STATUS.UNDER_REVIEW,
  APPLICATION_STATUS.PENDING_ELIGIBILITY,
  APPLICATION_STATUS.PENDING_PD,
  APPLICATION_STATUS.RECOMMENDED,
];

function isOfferCustomerPhase(application) {
  if (!application) return false;
  if (OFFER_POST_SUBMIT_STATUSES.includes(application.application_status)) return true;
  if (application.customer_status === 'pending_offer') return true;
  if (application.internal_status === 'offer_sent') return true;
  return false;
}

function buildCustomerContext({
  existingApp,
  creditEligibility,
  reapplicationData,
  repaymentSummary,
  lastRejectedApp,
  eligibilityCompleted,
}) {
  const base = {
    canApply: creditEligibility?.allowed !== false,
    blockReason: creditEligibility?.allowed === false ? creditEligibility.userMessage : null,
    blockCode: creditEligibility?.code || null,
  };

  if (existingApp?.application_status === APPLICATION_STATUS.DISBURSED) {
    return {
      ...base,
      phase: 'active_loan',
      canApply: false,
      applicationStatus: existingApp.application_status,
      isOverdue: !!repaymentSummary?.isOverdue,
      pendingAmount: repaymentSummary?.pendingAmount ?? null,
      nextDueDate: repaymentSummary?.nextDueDate ?? null,
    };
  }

  if (existingApp && UNDER_REVIEW_STATUSES.includes(existingApp.application_status)) {
    return {
      ...base,
      phase: 'under_review',
      canApply: false,
      applicationStatus: existingApp.application_status,
    };
  }

  if (existingApp && isOfferCustomerPhase(existingApp)) {
    return {
      ...base,
      phase: 'post_offer',
      canApply: false,
      applicationStatus: existingApp.application_status,
      customerStatus: existingApp.customer_status || null,
    };
  }

  if (existingApp?.application_status === APPLICATION_STATUS.DRAFT) {
    return {
      ...base,
      phase: reapplicationData?.isReturningUser ? 'application_draft_returning' : 'application_draft',
      applicationStatus: 'draft',
    };
  }

  if (!existingApp && lastRejectedApp && creditEligibility?.allowed === false) {
    return {
      ...base,
      phase: 'reapply_blocked',
      canApply: false,
      lastRejectedApplicationNumber: publicLoanRef(lastRejectedApp),
    };
  }

  if (!existingApp && reapplicationData?.isReturningUser) {
    return {
      ...base,
      phase: creditEligibility?.allowed === false ? 'reapply_blocked' : 'reapply_eligible',
      previousLoansCount: reapplicationData.previousLoansCount ?? 0,
      closedLoansCount: reapplicationData.closedLoansCount ?? 0,
      lastClosedLoan: reapplicationData.lastClosedLoan ?? null,
      maxLoanAmount: reapplicationData.previousProfile?.maxLoanAmount ?? null,
    };
  }

  if (!eligibilityCompleted) {
    return { ...base, phase: 'eligibility_required' };
  }

  return {
    ...base,
    phase: creditEligibility?.allowed === false ? 'reapply_blocked' : 'onboarding',
  };
}

module.exports = {
  isOfferCustomerPhase,
  buildCustomerContext,
  OFFER_POST_SUBMIT_STATUSES,
};
