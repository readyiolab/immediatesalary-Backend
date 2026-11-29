/**
 * Plain async credit-decision runner (no LangGraph).
 * Preserves BRE tiered rules + Income-Bureau eligibility node flow.
 */

// When AA is not live, skip the consent flow and decide using CRIF only.
// Production: keep DIGITAP_BANK_DATA_LIVE_ENABLED=false until Digitap sends keys.
const { isDigitapAaLive } = require('../../../services/digitap/digitapAaMode');

const { createInitialState } = require('./state');
const {
  nodeLoadConfig,
  nodeFetchCibil,
  nodeClassifyCibil,
  nodeIncomeBureauEligibility,
  nodePreApprove,
  nodeHardReject,
  nodeManualReviewBureau,
  nodeInitiateAaConsent,
  nodeCheckAaConsent,
  nodeFetchAaReport,
  nodeFinalDecisionWithAa,
  nodeConsentTimeout,
} = require('./nodes');

function merge(state, patch) {
  if (!patch || typeof patch !== 'object') return state;
  return { ...state, ...patch };
}

async function apply(state, nodeFn) {
  const patch = await nodeFn(state);
  return merge(state, patch);
}

function routeAfterClassification(state) {
  const route = state.engineRoute;
  if (route === 'hard_reject' || state.bureauRedFlagHit) return 'hard_reject';
  if (route === 'pre_approve') return 'eligibility';
  if (route === 'manual_review') return 'eligibility';

  const score = Number(state.cibilReport?.score);
  const rejectBelow = state.breConfig?.cibil_thresholds?.reject_below ?? 600;
  if (state.cibilBand === 'low' && !Number.isNaN(score) && score < rejectBelow) {
    return 'hard_reject';
  }
  if (state.cibilBand === 'excellent') return 'eligibility';

  return 'request_aa';
}

function routeAfterEligibility(state) {
  const target = state.postEligibilityTarget;
  if (target === 'hard_reject') return 'hard_reject';
  if (target === 'manual_review') return 'manual_review';
  if (target === 'pre_approve') return 'pre_approve';
  if (target === 'final') return 'final';
  return 'request_aa';
}

function routeAfterConsentCheck(state) {
  const status = state.aaConsentStatus;
  if (status === 'granted') return 'fetch_aa_report';
  if (status === 'timeout' || status === 'denied') return 'consent_timeout';
  return 'still_waiting';
}

function hasMappedAaReport(state) {
  return Boolean(state?.aaReport && !state.aaReport.mapping_pending);
}

async function finishEligibilityBranch(state) {
  let s = await apply(state, nodeIncomeBureauEligibility);

  // AA already mapped on this run: never re-request consent — prefer full-phase final,
  // or manual_review (which now also evaluates full phase for Feature Risk).
  if (hasMappedAaReport(s) && routeAfterEligibility(s) === 'request_aa') {
    s = { ...s, postEligibilityTarget: 'final' };
  }

  const next = routeAfterEligibility(s);
  if (next === 'hard_reject') return apply(s, nodeHardReject);
  if (next === 'manual_review') return apply(s, nodeManualReviewBureau);
  if (next === 'pre_approve') return apply(s, nodePreApprove);
  if (next === 'final') return apply(s, nodeFinalDecisionWithAa);
  // request_aa — when AA is not live, decide using CRIF only (manual review)
  if (!isDigitapAaLive()) {
    return apply(s, nodeManualReviewBureau);
  }
  return apply(s, nodeInitiateAaConsent);
}

/**
 * Full credit decision from cold start.
 * Returns final state (not a wrapper). Pauses after AA consent initiation.
 */
async function runCreditDecision(initialState, { threadId } = {}) {
  const tid = threadId || `app-${initialState.applicationId}`;
  let state = createInitialState({
    ...initialState,
    graphThreadId: tid,
    createdAt: initialState.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });

  state = await apply(state, nodeLoadConfig);
  state = await apply(state, nodeFetchCibil);
  state = await apply(state, nodeClassifyCibil);

  const classRoute = routeAfterClassification(state);
  if (classRoute === 'hard_reject') {
    return apply(state, nodeHardReject);
  }
  if (classRoute === 'eligibility') {
    return finishEligibilityBranch(state);
  }

  // Soft / AA path — skip AA when not live, decide using CRIF only
  if (!isDigitapAaLive()) {
    return finishEligibilityBranch(state);
  }
  return apply(state, nodeInitiateAaConsent);
}

/**
 * Continue after AA consent is granted (or denied/timeout).
 * Rebuilds config/CIBIL when missing from a thin resume state.
 */
async function runAaCompletion(partialState = {}) {
  let state = createInitialState(partialState);

  if (!state.breConfig) {
    state = await apply(state, nodeLoadConfig);
  }
  if (!state.cibilReport && state.userId) {
    state = await apply(state, nodeFetchCibil);
  }
  if (!state.engineRoute && state.cibilReport) {
    state = await apply(state, nodeClassifyCibil);
  }

  state = await apply(state, nodeCheckAaConsent);
  const consentRoute = routeAfterConsentCheck(state);

  if (consentRoute === 'still_waiting') {
    return state;
  }
  if (consentRoute === 'consent_timeout') {
    return apply(state, nodeConsentTimeout);
  }

  state = await apply(state, nodeFetchAaReport);
  return finishEligibilityBranch(state);
}

/**
 * Resume without in-memory checkpointer — expects rebuilt state fields in patch.
 * Prefer resumeCreditDecisionForRef → runAaCompletion when consent is granted.
 */
async function resumeCreditDecision(threadId, patch = {}) {
  const state = createInitialState({
    ...patch,
    graphThreadId: threadId || patch.graphThreadId || null,
  });
  return runAaCompletion(state);
}

/** No-op stub: in-memory LangGraph checkpointer removed */
async function getCreditDecisionState(threadId) {
  return { values: { graphThreadId: threadId }, next: [] };
}

/** Compatibility stub — runner is not a compiled graph */
function buildCreditDecisionGraph() {
  return {
    invoke: async (input) => runCreditDecision(input),
    getState: async () => ({ values: {}, next: [] }),
  };
}

module.exports = {
  buildCreditDecisionGraph,
  runCreditDecision,
  resumeCreditDecision,
  runAaCompletion,
  getCreditDecisionState,
  routeAfterClassification,
  routeAfterEligibility,
  routeAfterConsentCheck,
  merge,
};
