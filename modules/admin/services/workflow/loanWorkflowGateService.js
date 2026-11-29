const { APPLICATION_STATUS } = require('../../../../config/constants');

/**
 * Loan Workflow Gate Service
 * Centralized status-based gating and permission controls.
 * Ensures applications strictly adhere to the submission workflow:
 * Draft applications cannot be reviewed, processed, approved, or offered.
 */

// Statuses that represent an unsubmitted customer draft
const DRAFT_STATUSES = new Set([
  APPLICATION_STATUS.DRAFT,
]);

// Processing actions that are strictly prohibited on draft applications, regardless of role
const PROHIBITED_DRAFT_ACTIONS = [
  'process',
  'review',
  'under_review',
  'recommend',
  'submit_to_underwriter',
  'approve',
  'send_offer',
  'save_cam',
  'calculate_cam',
];

/**
 * Checks if a given application or status string is in draft state.
 */
function isDraftStatus(appOrStatus) {
  const status = typeof appOrStatus === 'object' && appOrStatus !== null
    ? appOrStatus.application_status
    : appOrStatus;
  return String(status || '').toLowerCase() === APPLICATION_STATUS.DRAFT;
}

/**
 * Enforces that an application is fully submitted before any processing or offer action.
 * Throws a 400 error if the application is in draft status.
 * This rule applies REGARDLESS of user role (super_admin, admin, credit_manager, underwriter).
 */
function assertApplicationSubmitted(application, actionLabel = 'process application') {
  if (!application) {
    const err = new Error('Application not found');
    err.statusCode = 404;
    throw err;
  }

  if (isDraftStatus(application)) {
    const err = new Error(
      `Cannot ${actionLabel}: Application is in draft status. The customer must complete all required steps and submit the application before it can enter the review and processing workflow.`
    );
    err.statusCode = 400;
    throw err;
  }
}

/**
 * Enforces that an offer cannot be sent on an application that has not been submitted or approved.
 */
function assertCanSendOffer(application, roleCode = null) {
  assertApplicationSubmitted(application, 'send offer to customer');

  const status = String(application.application_status || '').toLowerCase();
  const allowedOfferStatuses = [
    APPLICATION_STATUS.RECOMMENDED,
    APPLICATION_STATUS.APPROVED,
    APPLICATION_STATUS.OFFER_SENT,
    APPLICATION_STATUS.OFFER_REJECTED,
  ];

  if (!allowedOfferStatuses.includes(status)) {
    const err = new Error(
      `Cannot send offer: Application status is '${status}'. Offers can only be sent after underwriting recommendation/approval.`
    );
    err.statusCode = 400;
    throw err;
  }
}

/**
 * Enforces that an application cannot be approved while in draft or unrecommended status.
 */
function assertCanApprove(application, roleCode = null) {
  assertApplicationSubmitted(application, 'approve application');

  const status = String(application.application_status || '').toLowerCase();
  const allowedApproveStatuses = [
    APPLICATION_STATUS.RECOMMENDED,
    APPLICATION_STATUS.APPROVED,
    APPLICATION_STATUS.OFFER_SENT,
    APPLICATION_STATUS.OFFER_REJECTED,
  ];

  if (!allowedApproveStatuses.includes(status)) {
    const err = new Error(
      `Cannot approve application: Application status is '${status}'. Application must be recommended by Credit Manager before approval.`
    );
    err.statusCode = 400;
    throw err;
  }
}

/**
 * Enforces that an application cannot be submitted to underwriter while in draft status.
 */
function assertCanSubmitToUnderwriter(application, roleCode = null) {
  assertApplicationSubmitted(application, 'submit CAM to Underwriter');
}

/**
 * Validates whether a target status transition is permitted from draft.
 * Staff cannot transition draft to submitted or processing statuses.
 */
function assertValidTransitionFromDraft(targetStatus, roleCode = null) {
  const target = String(targetStatus || '').toLowerCase();

  // Terminal actions allowed on draft (e.g. rejection or cancellation)
  const allowedFromDraft = [
    APPLICATION_STATUS.DRAFT,
    APPLICATION_STATUS.REJECTED,
    APPLICATION_STATUS.CANCELLED,
  ];

  if (!allowedFromDraft.includes(target)) {
    const err = new Error(
      `Cannot move application from 'draft' to '${target}'. The customer must complete all required steps and submit the application themselves.`
    );
    err.statusCode = 400;
    throw err;
  }
}

/**
 * Returns whether a workflow action is permitted on the application based on status.
 */
function getWorkflowActionState(application, roleCode = null) {
  const isDraft = isDraftStatus(application);
  return {
    isDraft,
    canProcess: !isDraft,
    canSendOffer: !isDraft && [
      APPLICATION_STATUS.RECOMMENDED,
      APPLICATION_STATUS.APPROVED,
      APPLICATION_STATUS.OFFER_SENT,
      APPLICATION_STATUS.OFFER_REJECTED,
    ].includes(String(application?.application_status || '').toLowerCase()),
    canApprove: !isDraft && [
      APPLICATION_STATUS.RECOMMENDED,
      APPLICATION_STATUS.APPROVED,
      APPLICATION_STATUS.OFFER_SENT,
      APPLICATION_STATUS.OFFER_REJECTED,
    ].includes(String(application?.application_status || '').toLowerCase()),
    canSubmitToUnderwriter: !isDraft,
  };
}

module.exports = {
  isDraftStatus,
  assertApplicationSubmitted,
  assertCanSendOffer,
  assertCanApprove,
  assertCanSubmitToUnderwriter,
  assertValidTransitionFromDraft,
  getWorkflowActionState,
  DRAFT_STATUSES,
  PROHIBITED_DRAFT_ACTIONS,
};
