/**
 * Role queue statuses — shared by reports and workflow verification.
 */
const ROLE_QUEUE_STATUSES = {
  telecaller: ['draft', 'submitted'],
  credit_manager: [
    'submitted',
    'under_review',
    'pending_eligibility',
    'pending_pd',
    'returned_to_credit_manager',
    'recommended',
    'approved',
    'offer_sent',
    'offer_accepted',
    'video_declaration_pending',
    'video_declaration_submitted',
    'video_declaration_rejected',
    'esign_pending',
    'esign_completed',
    'mandate_pending',
    'payment_pending',
    'disbursed',
  ],
  underwriter: [
    'submitted',
    'under_review',
    'pending_eligibility',
    'pending_pd',
    'returned_to_credit_manager',
    'recommended',
    'approved',
    'rejected',
    'offer_sent',
    'offer_accepted',
    'video_declaration_pending',
    'video_declaration_submitted',
    'video_declaration_rejected',
    'esign_pending',
    'esign_completed',
    'mandate_pending',
    'payment_pending',
    'disbursed',
    'defaulted',
    'closed',
    'closed_without_full_penalty',
    'settled',
  ],
  operations: [
    'approved',
    'offer_sent',
    'offer_accepted',
    'video_declaration_pending',
    'video_declaration_submitted',
    'video_declaration_rejected',
    'esign_pending',
    'esign_completed',
    'mandate_pending',
    'payment_pending',
    'disbursed',
    'defaulted',
  ],
  operations_manager: [
    'approved',
    'offer_sent',
    'offer_accepted',
    'video_declaration_pending',
    'video_declaration_submitted',
    'video_declaration_rejected',
    'esign_pending',
    'esign_completed',
    'mandate_pending',
    'payment_pending',
    'disbursed',
    'defaulted',
  ],
  collection_manager: ['disbursed'],
  collection_executive: ['disbursed'],
};

/**
 * Statuses every credit manager may read team-wide (not only their assigned queue).
 * Write access stays assignment-bound via assertCreditManagerAccess.
 */
const CREDIT_MANAGER_SHARED_STATUSES = [
  'closed',
  'closed_without_full_penalty',
  'rejected',
  'offer_rejected',
  'disbursed',
];

/**
 * Credit managers always see their own cases through disbursal, even if tbl_role_status_access drifted.
 * Only adds statuses — never removes one granted in the DB.
 */
function withRolePipelineStatuses(roleCode, statuses) {
  const base = Array.isArray(statuses) ? statuses : [];
  const code = String(roleCode || '').toLowerCase();
  if (code === 'credit_manager') {
    return [...new Set([...base, ...ROLE_QUEUE_STATUSES.credit_manager, ...CREDIT_MANAGER_SHARED_STATUSES])];
  }
  if (code === 'underwriter' || code === 'approver') {
    return [...new Set([...base, 'draft', ...ROLE_QUEUE_STATUSES.underwriter])];
  }
  return base;
}

module.exports = {
  ROLE_QUEUE_STATUSES,
  CREDIT_MANAGER_SHARED_STATUSES,
  withRolePipelineStatuses,
};
