/**
 * Centralized Application Constants
 * Shared enums and constants used across multiple modules.
 */

const APPLICATION_STATUS = {
  // Telecaller statuses
  DRAFT: 'draft',
  SUBMITTED: 'submitted',

  // Credit Manager statuses
  UNDER_REVIEW: 'under_review',
  PENDING_ELIGIBILITY: 'pending_eligibility',
  PENDING_PD: 'pending_pd',
  RECOMMENDED: 'recommended',
  RETURNED_TO_CREDIT_MANAGER: 'returned_to_credit_manager',

  // Underwriter statuses
  APPROVED: 'approved',
  REJECTED: 'rejected',
  OFFER_SENT: 'offer_sent',
  OFFER_ACCEPTED: 'offer_accepted',
  OFFER_REJECTED: 'offer_rejected',

  // Strict Loan Journey statuses (Video → e-Sign → Disburse)
  VIDEO_DECLARATION_PENDING: 'video_declaration_pending',
  VIDEO_DECLARATION_SUBMITTED: 'video_declaration_submitted',
  VIDEO_DECLARATION_REJECTED: 'video_declaration_rejected',

  // Operations Manager statuses
  ESIGN_PENDING: 'esign_pending',
  ESIGN_COMPLETED: 'esign_completed',
  MANDATE_PENDING: 'mandate_pending',
  PAYMENT_PENDING: 'payment_pending',
  DISBURSED: 'disbursed',

  // Final statuses
  CLOSED: 'closed',
  CLOSED_WITHOUT_FULL_PENALTY: 'closed_without_full_penalty',
  SETTLEMENT_CLOSED: 'settlement_closed',
  DEFAULTED: 'defaulted',
  CANCELLED: 'cancelled'
};

const REPAYMENT_STATUS = {
  PENDING: 'pending',
  UNDER_REVIEW: 'under_review',
  PAID: 'paid',
  REJECTED: 'rejected'
};

const ELIGIBILITY_STATUS = {
  NOT_CHECKED: 'not_checked',
  ELIGIBLE: 'eligible',
  NOT_ELIGIBLE: 'not_eligible'
};

const STEP_STATUS = {
  PENDING: 'pending',
  IN_PROGRESS: 'in_progress',
  COMPLETED: 'completed',
  FAILED: 'failed'
};

const ADMIN_STATUS = {
  ACTIVE: 'active',
  INACTIVE: 'inactive',
  BLOCKED: 'blocked'
};

// Penal interest rate: 2% per day on overdue amount
const PENAL_INTEREST_RATE = 0.02;

// eNACH authorization ceiling = regular EMI × this multiplier (collection cap, not auto-debit size)
const MANDATE_AMOUNT_MULTIPLIER = Math.max(
  1,
  parseInt(process.env.MANDATE_AMOUNT_MULTIPLIER || '3', 10) || 3
);

// Ledger entry types that represent customer cash received (Cash_At_Bank debit)
const CASH_IN_ENTRY_TYPES = ['REPAYMENT', 'PREPAYMENT', 'PART_PAYMENT', 'SETTLEMENT', 'PENALTY_WAIVER'];
const CASH_IN_ENTRY_TYPES_SQL = CASH_IN_ENTRY_TYPES.map((t) => `'${t}'`).join(', ');

// Reloan: UAN fetches, reference verifications, bank statements and salary slips older than this are not reused
const RELOAN_CARRY_FORWARD_MAX_AGE_DAYS = Math.max(
  1,
  parseInt(process.env.RELOAN_CARRY_FORWARD_MAX_AGE_DAYS || '180', 10) || 180
);

module.exports = {
  APPLICATION_STATUS,
  REPAYMENT_STATUS,
  ELIGIBILITY_STATUS,
  STEP_STATUS,
  ADMIN_STATUS,
  PENAL_INTEREST_RATE,
  MANDATE_AMOUNT_MULTIPLIER,
  CASH_IN_ENTRY_TYPES,
  CASH_IN_ENTRY_TYPES_SQL,
  RELOAN_CARRY_FORWARD_MAX_AGE_DAYS,
};
