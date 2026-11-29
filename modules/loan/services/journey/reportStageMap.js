/**
 * Canonical reporting stages and application_status mapping.
 * Source of truth for Credit Manager / Telecaller / UW / Ops / funnel reports.
 */

const STAGES = [
  'lead',
  'telecaller',
  'application',
  'credit_manager',
  'verification',
  'underwriter',
  'offer_sent',
  'offer_accepted',
  'video_declaration',
  'video_verified',
  'operations',
  'esign',
  'emandate',
  'disbursal',
  'bank',
];

const STAGE_LABELS = {
  lead: 'Leads',
  telecaller: 'Telecaller Applications',
  application: 'Application',
  credit_manager: 'Credit Verification',
  verification: 'Verification',
  underwriter: 'Underwriting',
  offer_sent: 'Offer Sent',
  offer_accepted: 'Offer Accepted',
  video_declaration: 'Video Declaration',
  video_verified: 'Video Verified',
  operations: 'Operations',
  esign: 'Sign Initiated',
  emandate: 'e-Mandate',
  disbursal: 'Disbursal',
  bank: 'Bank Transfer',
};

const FUNNEL_STAGES = [
  'lead',
  'telecaller',
  'credit_manager',
  'underwriter',
  'offer_sent',
  'offer_accepted',
  'video_declaration',
  'video_verified',
  'operations',
  'esign',
  'emandate',
  'disbursal',
  'bank',
];

/** Rank used to decide whether an application has reached a funnel stage. */
const STATUS_RANK = {
  draft: 10,
  submitted: 20,
  pending_eligibility: 25,
  under_review: 30,
  pending_pd: 35,
  returned_to_credit_manager: 36,
  recommended: 40,
  approved: 50,
  offer_sent: 60,
  offer_accepted: 70,
  offer_rejected: 61,
  rejected: 21,
  video_declaration_pending: 80,
  video_declaration_submitted: 85,
  video_declaration_rejected: 81,
  esign_pending: 100,
  esign_completed: 110,
  mandate_pending: 120,
  payment_pending: 130,
  disbursed: 140,
  closed: 150,
  defaulted: 141,
  cancelled: 11,
  settled: 145,
};

const STAGE_REACHED_RANK = {
  lead: 10,
  telecaller: 10,
  application: 20,
  credit_manager: 20,
  verification: 30,
  underwriter: 40,
  offer_sent: 60,
  offer_accepted: 70,
  video_declaration: 80,
  video_verified: 100,
  operations: 85,
  esign: 100,
  emandate: 120,
  disbursal: 130,
  bank: 140,
};

const STAGE_PENDING_STATUSES = {
  lead: ['draft'],
  telecaller: ['draft', 'pending_eligibility'],
  application: ['draft', 'pending_eligibility'],
  credit_manager: ['submitted', 'under_review', 'pending_eligibility', 'pending_pd', 'returned_to_credit_manager'],
  verification: ['under_review', 'pending_pd', 'returned_to_credit_manager'],
  underwriter: ['recommended', 'approved'],
  offer_sent: ['offer_sent'],
  offer_accepted: ['offer_accepted'],
  video_declaration: ['video_declaration_pending', 'video_declaration_submitted', 'video_declaration_rejected'],
  video_verified: [],
  operations: [
    'video_declaration_pending',
    'video_declaration_submitted',
    'video_declaration_rejected',
    'esign_pending',
    'esign_completed',
    'mandate_pending',
    'payment_pending',
  ],
  esign: ['esign_pending'],
  emandate: ['mandate_pending'],
  disbursal: ['payment_pending'],
  bank: ['disbursed'],
};

const STATUS_TO_STAGE = {
  draft: 'lead',
  submitted: 'credit_manager',
  pending_eligibility: 'credit_manager',
  under_review: 'verification',
  pending_pd: 'verification',
  returned_to_credit_manager: 'credit_manager',
  recommended: 'underwriter',
  approved: 'underwriter',
  rejected: 'credit_manager',
  offer_sent: 'offer_sent',
  offer_accepted: 'offer_accepted',
  offer_rejected: 'offer_sent',
  video_declaration_pending: 'video_declaration',
  video_declaration_submitted: 'video_declaration',
  video_declaration_rejected: 'video_declaration',
  esign_pending: 'esign',
  esign_completed: 'esign',
  mandate_pending: 'emandate',
  payment_pending: 'disbursal',
  disbursed: 'bank',
  closed: 'bank',
  defaulted: 'bank',
  cancelled: 'lead',
  settled: 'bank',
};

const CREDIT_POSITIVE_COMPLETED = [
  'recommended',
  'approved',
  'offer_sent',
  'offer_accepted',
  'video_declaration_pending',
  'video_declaration_submitted',
  'esign_pending',
  'esign_completed',
  'mandate_pending',
  'payment_pending',
  'disbursed',
  'closed',
];

const CREDIT_REJECTED = ['rejected', 'offer_rejected'];
const CREDIT_OPEN = ['submitted', 'under_review', 'pending_eligibility', 'pending_pd', 'returned_to_credit_manager'];
const CREDIT_VERIFICATION = ['under_review', 'pending_pd', 'pending_eligibility', 'returned_to_credit_manager'];
const TELECALLER_OPEN = ['draft', 'pending_eligibility'];
const UNDERWRITER_OPEN = [
  'recommended',
  'approved',
  'offer_sent',
  'offer_accepted',
  'video_declaration_pending',
  'video_declaration_submitted',
];
const OPS_OPEN = [
  'video_declaration_pending',
  'video_declaration_submitted',
  'video_declaration_rejected',
  'esign_pending',
  'esign_completed',
  'mandate_pending',
  'payment_pending',
];
const OPS_ROLE_CODES = ['operations_manager', 'operations'];

const NEXT_ACTION = {
  draft: 'Telecaller: start or complete the application',
  submitted: 'Credit Manager: begin verification',
  pending_eligibility: 'Complete eligibility / assisted fill',
  under_review: 'Credit Manager: finish verification and recommend',
  pending_pd: 'Complete personal discussion / field verification',
  returned_to_credit_manager: 'Credit Manager: resolve underwriter remarks and resubmit',
  recommended: 'Underwriter: prepare and send offer',
  approved: 'Underwriter: send offer to customer',
  offer_sent: 'Customer: accept offer',
  offer_accepted: 'Customer: record video declaration',
  offer_rejected: 'Closed — offer rejected',
  rejected: 'Closed — application rejected',
  video_declaration_pending: 'Customer: upload video declaration',
  video_declaration_submitted: 'Operations: verify video declaration',
  video_declaration_rejected: 'Customer: re-upload video declaration',
  esign_pending: 'Operations: initiate e-sign',
  esign_completed: 'Customer: complete e-mandate',
  mandate_pending: 'Complete e-mandate registration',
  payment_pending: 'Operations: queue disbursal and punch UTR',
  disbursed: 'Bank transfer complete',
  closed: 'Loan closed',
  defaulted: 'Collections follow-up',
  cancelled: 'Application cancelled',
};

function stageForStatus(status, { assignedTo } = {}) {
  const code = String(status || '').toLowerCase();
  if (code === 'draft' && assignedTo) return 'telecaller';
  if (code === 'esign_pending') return 'operations';
  return STATUS_TO_STAGE[code] || 'lead';
}

function statusRank(status) {
  return STATUS_RANK[String(status || '').toLowerCase()] || 0;
}

function hasReachedStage(status, stage) {
  return statusRank(status) >= (STAGE_REACHED_RANK[stage] || 0);
}

function isPendingInStage(status, stage) {
  const list = STAGE_PENDING_STATUSES[stage] || [];
  return list.includes(String(status || '').toLowerCase());
}

/**
 * Explicit funnel outcome so rejected/cancelled are not inferred from rank gaps.
 * pending  — currently sitting in this stage
 * completed — reached this stage and has moved on (or finished it)
 * not_reached — has not entered this stage
 */
function stageOutcome(status, stage) {
  const code = String(status || '').toLowerCase();
  if (!code) return 'not_reached';
  if (isPendingInStage(code, stage)) return 'pending';
  if (stage === 'lead') return 'completed';
  if (stage === 'telecaller') {
    if (code === 'cancelled') return 'not_reached';
    return hasReachedStage(code, stage) ? 'completed' : 'not_reached';
  }
  if (stage === 'credit_manager' && CREDIT_REJECTED.includes(code)) return 'completed';
  if (!hasReachedStage(code, stage)) return 'not_reached';
  return 'completed';
}

function funnelCountsFromStatusMap(byStatus = {}) {
  const grand = Object.values(byStatus).reduce((sum, n) => sum + Number(n || 0), 0);
  return FUNNEL_STAGES.map((stage) => {
    let pending = 0;
    let completed = 0;
    let total = 0;
    Object.entries(byStatus).forEach(([status, count]) => {
      const n = Number(count || 0);
      const outcome = stageOutcome(status, stage);
      if (outcome !== 'not_reached') total += n;
      if (outcome === 'pending') pending += n;
      if (outcome === 'completed') completed += n;
    });
    if (stage === 'lead' || stage === 'telecaller') {
      total = grand;
      if (stage === 'telecaller') {
        pending = (Number(byStatus.draft) || 0) + (Number(byStatus.pending_eligibility) || 0);
        completed = Math.max(0, grand - pending);
      }
    }
    return {
      stage,
      label: STAGE_LABELS[stage] || stage,
      total: Number(total) || 0,
      pending: Number(pending) || 0,
      completed: Number(completed) || 0,
    };
  });
}

function isTelecallerAssignable(status) {
  return TELECALLER_OPEN.includes(String(status || '').toLowerCase());
}

function nextActionForStatus(status) {
  return NEXT_ACTION[String(status || '').toLowerCase()] || 'Review application';
}

function ownerColumnForStage(stage) {
  if (stage === 'telecaller' || stage === 'lead' || stage === 'application') return 'assigned_to';
  if (stage === 'credit_manager' || stage === 'verification') return 'credit_assigned_to';
  if (['underwriter', 'offer_sent', 'offer_accepted'].includes(stage)) {
    return 'underwriter_assigned_to';
  }
  if (['video_declaration', 'video_verified', 'operations', 'esign', 'emandate', 'disbursal', 'bank'].includes(stage)) {
    return 'ops_assigned_to';
  }
  return 'ops_assigned_to';
}

module.exports = {
  STAGES,
  STAGE_LABELS,
  FUNNEL_STAGES,
  STATUS_RANK,
  STAGE_REACHED_RANK,
  STAGE_PENDING_STATUSES,
  STATUS_TO_STAGE,
  CREDIT_POSITIVE_COMPLETED,
  CREDIT_REJECTED,
  CREDIT_OPEN,
  CREDIT_VERIFICATION,
  TELECALLER_OPEN,
  UNDERWRITER_OPEN,
  OPS_OPEN,
  OPS_ROLE_CODES,
  NEXT_ACTION,
  stageForStatus,
  statusRank,
  hasReachedStage,
  isPendingInStage,
  stageOutcome,
  funnelCountsFromStatusMap,
  isTelecallerAssignable,
  nextActionForStatus,
  ownerColumnForStage,
};
