/**
 * Credit-decision workflow state (plain object — no LangGraph).
 */

function createInitialState(partial = {}) {
  return {
    applicationRef: null,
    applicationId: null,
    userId: null,
    nbfcId: null,
    panNumber: null,
    declaredMonthlyIncome: null,
    requestedAmount: 0,
    loanProduct: null,

    breConfig: null,
    configVersion: null,

    cibilReport: null,
    cibilBand: null,
    bureauRedFlagHit: false,
    bureauRedFlagReason: null,
    engineRoute: null,

    aaRequired: false,
    aaConsentId: null,
    aaConsentStatus: 'not_requested',
    aaSessionId: null,
    aaConsentExpiresAt: null,
    hostedUrl: null,
    providerTxnId: null,
    aaReport: null,
    aaCleanliness: null,

    graphThreadId: null,

    finalVerdict: null,
    approvedAmount: null,
    approvedRoi: null,
    approvedTenureMonths: null,
    requiresGuarantor: false,
    reasoningTrail: [],

    engineResult: null,
    firedRules: [],
    notEvaluatedRules: [],
    compositeScore: null,
    scorecard: null,

    eligibilityAssessment: null,
    eligibilityDecision: null,
    eligibleAmount: null,
    postEligibilityTarget: null,

    createdAt: null,
    updatedAt: null,

    ...partial,
  };
}

/** @deprecated Use createInitialState — kept for import compatibility */
const CreditDecisionState = { createInitialState };

module.exports = { createInitialState, CreditDecisionState };
