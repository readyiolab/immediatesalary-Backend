const db = require('../../../config/database');
const TABLES = require('../../../config/tables');
const { resolveApplicationRef } = require('../../../utils/loan/resolveApplicationRef');
const { buildApplicantProfile } = require('./applicantProfileService');
const {
  getLatestAaSession,
  getActivePendingSession,
  supersedePendingSessions,
  getEffectiveAaSession,
  sessionHasStoredReport,
  loadAaSessionReportJson,
  createAaSession,
  getSessionByProviderRequestId,
  getSessionByProviderTxnId,
  getSessionByClientRefNum,
  updateAaSession,
  recordWebhookEvent,
  markWebhookProcessed,
} = require('./aaConsentService');
const {
  syncAaSession,
  syncApplicationAaSessions,
  scheduleAaFollowUpChecks,
  attemptsFromSession,
  getLastCheckedAt,
  isGrantedLike,
} = require('./aaSessionSync');
const { accountAggregatorService } = require('../../../services/bank/externalApiService');
const {
  runCreditDecision,
  resumeCreditDecision,
  runAaCompletion,
} = require('../graph/buildGraph');
const { enrichStaffDisplay, buildStaffSummary } = require('../utils/staffMessages');
const distributedLock = require('../../../utils/infra/distributedLock');
const digitapBankDataService = require('../../../services/account-aggregator/digitapBankDataService');
const digitapCreditAnalyticsService = require('../../../services/credit/digitapCreditAnalyticsService');
const vioCibilService = require('../../../services/credit/vioCibilService');
const authService = require('../../auth/services/authService');
const {
  normalizeDigitapBankReport,
} = require('../integrations/digitapBankReportNormalizer');
const {
  attachLenderAnalysisToAaReport,
} = require('../../../services/bank/statement-analyzer');
const {
  attachSalaryCamSuggestion,
} = require('../../../services/bank/salaryFromStatement');
const config = require('../../../config/dotenvConfig');
const { isDigitapAaLive, getAaLiveDiagnostics } = require('../../../services/digitap/digitapAaMode');
const { publicLoanRef, digioReferenceId } = require('../../../utils/identity/customerIdentity');
const { sendAaConsentLinkEmail } = require('../../../services/notification/notificationService');
const { resolveCustomerMobileForConsent } = require('../utils/customerMobile');
const redis = require('../../../utils/infra/redis');

const BRE_RUNS_TABLE = 'tbl_bre_credit_runs';
const BUREAU_SUMMARY_CACHE_SEC = 45;

function buildInitialState(application, profile, { crifOverrides = null, forceCrif = false } = {}) {
  return {
    applicationRef: digioReferenceId(application, application.id),
    applicationId: application.id,
    userId: application.user_id,
    nbfcId: process.env.NBFC_PARTNER_ID || 'LENDIGO_MICROCARE',
    panNumber: profile.pan,
    declaredMonthlyIncome: profile.monthly_income,
    requestedAmount: profile.loan_amount || application.principal_amount || 0,
    reasoningTrail: [],
    crifOverrides: crifOverrides || null,
    forceCrif: Boolean(forceCrif),
  };
}

function slimPersistedFeatures(features) {
  if (!features || typeof features !== 'object') return null;
  const overall = features.overall_creditworthiness_index;
  const composite = features.composite_risk_score;
  const fraud = features.fraud_risk_score;
  if (overall == null && composite == null && fraud == null) return null;
  return {
    overall_creditworthiness_index: overall ?? null,
    composite_risk_score: composite ?? null,
    fraud_risk_score: fraud ?? null,
  };
}

async function persistBreCreditRun({
  application,
  graphResult,
  createdBy = null,
}) {
  const slimFeatures = slimPersistedFeatures(graphResult.engineResult?.features);
  const suggestedTerms =
    graphResult.approvedAmount != null || graphResult.compositeScore != null || graphResult.engineResult || graphResult.eligibilityAssessment
      ? {
          amount: graphResult.approvedAmount ?? null,
          roi_annual_pct: graphResult.approvedRoi ?? null,
          tenure_months: graphResult.approvedTenureMonths ?? null,
          requires_guarantor: graphResult.requiresGuarantor ?? false,
          composite_score: graphResult.compositeScore ?? graphResult.scorecard?.composite_score ?? null,
          scorecard: graphResult.scorecard || graphResult.engineResult?.scorecard || null,
          fired_rules: graphResult.firedRules || graphResult.engineResult?.fired_rules || [],
          passed_rules: graphResult.passedRules || graphResult.engineResult?.passed_rules || [],
          waiting_aa: graphResult.waitingAaRules || graphResult.engineResult?.waiting_aa || [],
          not_in_crif: graphResult.notInCrifRules || graphResult.engineResult?.not_in_crif || [],
          not_evaluated: graphResult.notEvaluatedRules || graphResult.engineResult?.not_evaluated || [],
          all_rules: graphResult.allRules || graphResult.engineResult?.all_rules || [],
          feature_coverage:
            graphResult.featureCoverage || graphResult.engineResult?.feature_coverage || null,
          rule_pack_version: graphResult.engineResult?.rule_pack_version || null,
          engine_phase: graphResult.engineResult?.phase || null,
          income_bureau_eligibility: graphResult.eligibilityAssessment || null,
          eligible_amount: graphResult.eligibleAmount ?? null,
          eligibility_decision: graphResult.eligibilityDecision ?? null,
          override_action: graphResult.engineResult?.override_action || null,
          override_reasons: graphResult.engineResult?.override_reasons || null,
          mapped_feature_count: graphResult.engineResult?.mapped_feature_count ?? null,
          feature_vector_mode: graphResult.engineResult?.feature_vector_mode || null,
          // Slim 3 scores for summary GET — full vector stays in features_snapshot only
          features: slimFeatures,
        }
      : null;

  const baseRow = {
    loan_application_id: application.id,
    application_number: application.lead_id || digioReferenceId(application, application.id),
    nbfc_id: graphResult.nbfcId || process.env.NBFC_PARTNER_ID || 'LENDIGO_MICROCARE',
    config_version: graphResult.configVersion || graphResult.breConfig?.version,
    graph_thread_id: graphResult.graphThreadId,
    cibil_band: graphResult.cibilBand || null,
    aa_cleanliness: graphResult.aaCleanliness || null,
    aa_consent_status: graphResult.aaConsentStatus || null,
    final_verdict: graphResult.finalVerdict || null,
    approved_amount: graphResult.approvedAmount ?? null,
    approved_roi: graphResult.approvedRoi ?? null,
    approved_tenure_months: graphResult.approvedTenureMonths ?? null,
    requires_guarantor: graphResult.requiresGuarantor ? 1 : 0,
    reasoning_trail: JSON.stringify(graphResult.reasoningTrail || []),
    // Never persist Digitap raw CRIF blob — score + normalized accounts are enough for engine
    cibil_snapshot: JSON.stringify(slimCibilForPersist(graphResult.cibilReport)),
    aa_snapshot: JSON.stringify(graphResult.aaReport || {}),
    suggested_terms: suggestedTerms ? JSON.stringify(suggestedTerms) : null,
    created_by: createdBy,
  };

  const featureCols = {
    features_snapshot: graphResult.engineResult?.features
      ? JSON.stringify(graphResult.engineResult.features)
      : graphResult.featuresSnapshot
        ? JSON.stringify(graphResult.featuresSnapshot)
        : null,
    feature_availability: graphResult.engineResult?.feature_availability
      ? JSON.stringify(graphResult.engineResult.feature_availability)
      : null,
    feature_schema_version:
      graphResult.engineResult?.feature_schema_version ||
      graphResult.featureSchemaVersion ||
      null,
    override_action: graphResult.engineResult?.override_action || null,
    override_reasons: graphResult.engineResult?.override_reasons
      ? JSON.stringify(graphResult.engineResult.override_reasons)
      : null,
  };

  try {
    const insertResult = await db.insert(BRE_RUNS_TABLE, { ...baseRow, ...featureCols });
    return insertResult.insertId;
  } catch (err) {
    const msg = String(err.message || '');
    if (msg.includes('Unknown column') && /features_snapshot|feature_availability|override_/.test(msg)) {
      console.warn(
        '⚠️  Feature vector columns missing on tbl_bre_credit_runs — run migration 087. Persisting without snapshot.'
      );
      const insertResult = await db.insert(BRE_RUNS_TABLE, baseRow);
      return insertResult.insertId;
    }
    throw err;
  }
}

/** Drop Digitap raw blob before writing cibil_snapshot (accounts stay for engine). */
function slimCibilForPersist(report) {
  if (!report || typeof report !== 'object') return report || {};
  const { raw_report_json, ...rest } = report;
  return rest;
}

/** Tiny bureau flags for API responses — no tradelines / raw CRIF. */
function buildCibilSummary(report) {
  if (!report || typeof report !== 'object') return null;
  return {
    score: report.score ?? null,
    provider: report.provider ?? null,
    report_date: report.report_date ?? report.score_date ?? null,
    has_active_npa: report.has_active_npa ?? null,
    is_new_to_credit: report.is_new_to_credit ?? null,
    active_accounts: report.active_accounts ?? null,
    dpd_90_count: report.dpd_90_count ?? null,
    has_settlement_or_writeoff: report.has_settlement_or_writeoff ?? null,
  };
}

function collectRuleChecklist(graphResult) {
  const suggestedFromEngine = graphResult.engineResult || {};
  return {
    fired_rules: graphResult.firedRules || suggestedFromEngine.fired_rules || [],
    passed_rules: graphResult.passedRules || suggestedFromEngine.passed_rules || [],
    waiting_aa: graphResult.waitingAaRules || suggestedFromEngine.waiting_aa || [],
    not_in_crif: graphResult.notInCrifRules || suggestedFromEngine.not_in_crif || [],
    not_evaluated_rules: graphResult.notEvaluatedRules || suggestedFromEngine.not_evaluated || [],
    all_rules: graphResult.allRules || suggestedFromEngine.all_rules || [],
    feature_coverage:
      graphResult.featureCoverage || suggestedFromEngine.feature_coverage || null,
  };
}

/** Lean embed for application bootstrap — verdict + amounts only. */
function formatCreditSummary(graphResult, runId) {
  const suggestedFromEngine = graphResult.engineResult || {};
  const checklist = collectRuleChecklist(graphResult);
  const staffSummary = buildStaffSummary(graphResult);

  return {
    runId,
    applicationRef: graphResult.applicationRef,
    applicationId: graphResult.applicationId,
    finalVerdict: graphResult.finalVerdict,
    cibilBand: graphResult.cibilBand,
    aaCleanliness: graphResult.aaCleanliness,
    aaConsentStatus: graphResult.aaConsentStatus,
    approvedAmount: graphResult.approvedAmount,
    approvedRoi: graphResult.approvedRoi,
    approvedTenureMonths: graphResult.approvedTenureMonths,
    requiresGuarantor: graphResult.requiresGuarantor,
    eligibleAmount: graphResult.eligibleAmount ?? null,
    eligibilityDecision: graphResult.eligibilityDecision || null,
    composite_score: graphResult.compositeScore ?? graphResult.scorecard?.composite_score ?? null,
    staff_summary: staffSummary,
    reasoning_summary: staffSummary,
    ...enrichStaffDisplay(graphResult),
    awaitingAaConsent: graphResult.finalVerdict === 'AWAITING_AA_CONSENT',
    hostedUrl: graphResult.hostedUrl || null,
    suggested_terms: {
      amount: graphResult.approvedAmount ?? null,
      roi_annual_pct: graphResult.approvedRoi ?? null,
      tenure_months: graphResult.approvedTenureMonths ?? null,
      requires_guarantor: graphResult.requiresGuarantor ?? false,
      override_action: suggestedFromEngine.override_action || null,
      override_reasons: suggestedFromEngine.override_reasons || null,
      mapped_feature_count: suggestedFromEngine.mapped_feature_count ?? null,
      feature_vector_mode: suggestedFromEngine.feature_vector_mode || null,
      eligible_amount: graphResult.eligibleAmount ?? null,
      rules_total: Array.isArray(checklist.all_rules) ? checklist.all_rules.length : 0,
      fired_count: Array.isArray(checklist.fired_rules) ? checklist.fired_rules.length : 0,
      waiting_aa_count: Array.isArray(checklist.waiting_aa) ? checklist.waiting_aa.length : 0,
      not_in_crif_count: Array.isArray(checklist.not_in_crif) ? checklist.not_in_crif.length : 0,
    },
    engineResult: {
      override_action: suggestedFromEngine.override_action || null,
      override_reasons: suggestedFromEngine.override_reasons || null,
      mapped_feature_count: suggestedFromEngine.mapped_feature_count ?? null,
      feature_vector_mode: suggestedFromEngine.feature_vector_mode || null,
    },
    // Marker so UI knows to fetch full detail for Credit Check sheet
    _creditView: 'summary',
  };
}

/**
 * Full Credit Check sheet payload — rule buckets once at top level; no raw CRIF / tradelines.
 */
function formatResponse(graphResult, runId) {
  const suggestedFromEngine = graphResult.engineResult || {};
  const suggestedTerms =
    graphResult.approvedAmount != null || graphResult.compositeScore != null
      ? {
          amount: graphResult.approvedAmount ?? null,
          roi_annual_pct: graphResult.approvedRoi ?? null,
          tenure_months: graphResult.approvedTenureMonths ?? null,
          requires_guarantor: graphResult.requiresGuarantor ?? false,
          composite_score: graphResult.compositeScore ?? graphResult.scorecard?.composite_score ?? null,
        }
      : null;

  const checklist = collectRuleChecklist(graphResult);

  return {
    runId,
    applicationRef: graphResult.applicationRef,
    applicationId: graphResult.applicationId,
    finalVerdict: graphResult.finalVerdict,
    cibilBand: graphResult.cibilBand,
    aaCleanliness: graphResult.aaCleanliness,
    aaConsentStatus: graphResult.aaConsentStatus,
    approvedAmount: graphResult.approvedAmount,
    approvedRoi: graphResult.approvedRoi,
    approvedTenureMonths: graphResult.approvedTenureMonths,
    requiresGuarantor: graphResult.requiresGuarantor,
    // Compact terms — no duplicated rule arrays (those live at top level)
    suggested_terms: {
      ...(suggestedTerms || {}),
      override_action: graphResult.engineResult?.override_action || null,
      override_reasons: graphResult.engineResult?.override_reasons || null,
      mapped_feature_count: graphResult.engineResult?.mapped_feature_count ?? null,
      feature_vector_mode: graphResult.engineResult?.feature_vector_mode || null,
      feature_coverage: checklist.feature_coverage,
      eligible_amount: graphResult.eligibleAmount ?? null,
      income_bureau_eligibility: graphResult.eligibilityAssessment || null,
      scorecard: graphResult.scorecard || suggestedFromEngine.scorecard || null,
    },
    engineResult: graphResult.engineResult
      ? {
          override_action: graphResult.engineResult.override_action,
          override_reasons: graphResult.engineResult.override_reasons,
          mapped_feature_count: graphResult.engineResult.mapped_feature_count,
          feature_vector_mode: graphResult.engineResult.feature_vector_mode,
          feature_schema_version: graphResult.engineResult.feature_schema_version,
          feature_coverage: graphResult.engineResult.feature_coverage || null,
          features: {
            overall_creditworthiness_index:
              graphResult.engineResult.features?.overall_creditworthiness_index ?? null,
            composite_risk_score: graphResult.engineResult.features?.composite_risk_score ?? null,
            fraud_risk_score: graphResult.engineResult.features?.fraud_risk_score ?? null,
          },
        }
      : null,
    eligibilityAssessment: graphResult.eligibilityAssessment || null,
    eligibilityDecision: graphResult.eligibilityDecision || null,
    eligibleAmount: graphResult.eligibleAmount ?? null,
    reasoning_trail: graphResult.reasoningTrail || [],
    reasoning_summary: buildStaffSummary(graphResult),
    staff_summary: buildStaffSummary(graphResult),
    ...enrichStaffDisplay(graphResult),
    graphThreadId: graphResult.graphThreadId,
    configVersion: graphResult.configVersion,
    cibil_summary: buildCibilSummary(graphResult.cibilReport),
    // Intentionally omit full cibil_snapshot / aa_snapshot (use bureau/bank summary APIs)
    awaitingAaConsent: graphResult.finalVerdict === 'AWAITING_AA_CONSENT',
    hostedUrl: graphResult.hostedUrl || null,
    composite_score: graphResult.compositeScore ?? graphResult.scorecard?.composite_score ?? null,
    scorecard: graphResult.scorecard || suggestedFromEngine.scorecard || null,
    fired_rules: checklist.fired_rules,
    passed_rules: checklist.passed_rules,
    waiting_aa_rules: checklist.waiting_aa,
    not_in_crif_rules: checklist.not_in_crif,
    all_rules: checklist.all_rules,
    not_evaluated_rules: checklist.not_evaluated_rules,
    feature_coverage: checklist.feature_coverage,
    engine_phase: suggestedFromEngine.phase || null,
    rule_pack_version: suggestedFromEngine.rule_pack_version || null,
    _creditView: 'detail',
  };
}

function parseJsonField(value) {
  if (!value) return null;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function mapRowToGraphResult(row, applicationRef, applicationId) {
  const suggested = parseJsonField(row.suggested_terms) || {};
  return {
    applicationRef,
    applicationId,
    finalVerdict: row.final_verdict,
    cibilBand: row.cibil_band,
    aaCleanliness: row.aa_cleanliness,
    aaConsentStatus: row.aa_consent_status,
    approvedAmount: row.approved_amount != null ? Number(row.approved_amount) : null,
    approvedRoi: row.approved_roi != null ? Number(row.approved_roi) : null,
    approvedTenureMonths: row.approved_tenure_months != null ? Number(row.approved_tenure_months) : null,
    requiresGuarantor: row.requires_guarantor === 1,
    reasoningTrail: parseJsonField(row.reasoning_trail) || [],
    cibilReport: parseJsonField(row.cibil_snapshot),
    aaReport: parseJsonField(row.aa_snapshot),
    graphThreadId: row.graph_thread_id,
    configVersion: row.config_version,
    compositeScore: suggested.composite_score ?? null,
    scorecard: suggested.scorecard || null,
    firedRules: suggested.fired_rules || [],
    passedRules: suggested.passed_rules || [],
    waitingAaRules: suggested.waiting_aa || [],
    notInCrifRules: suggested.not_in_crif || [],
    allRules: suggested.all_rules || [],
    notEvaluatedRules: suggested.not_evaluated || [],
    featureCoverage: suggested.feature_coverage || null,
    eligibleAmount: suggested.eligible_amount ?? null,
    eligibilityDecision: suggested.eligibility_decision ?? null,
    eligibilityAssessment: suggested.income_bureau_eligibility || null,
    engineResult: {
      phase: suggested.engine_phase || null,
      fired_rules: suggested.fired_rules || [],
      passed_rules: suggested.passed_rules || [],
      waiting_aa: suggested.waiting_aa || [],
      not_in_crif: suggested.not_in_crif || [],
      not_evaluated: suggested.not_evaluated || [],
      all_rules: suggested.all_rules || [],
      feature_coverage: suggested.feature_coverage || null,
      scorecard: suggested.scorecard || null,
      rule_pack_version: suggested.rule_pack_version || null,
      override_action: suggested.override_action || null,
      override_reasons: suggested.override_reasons || null,
      mapped_feature_count: suggested.mapped_feature_count ?? null,
      feature_vector_mode: suggested.feature_vector_mode || null,
      features: suggested.features || null,
    },
  };
}

/** Summary path: parse suggested_terms only — never touch cibil/aa snapshot blobs. */
function mapSummaryRowToGraphResult(row, applicationRef, applicationId) {
  const suggested = parseJsonField(row.suggested_terms) || {};
  return {
    applicationRef,
    applicationId,
    finalVerdict: row.final_verdict,
    cibilBand: row.cibil_band,
    aaCleanliness: row.aa_cleanliness,
    aaConsentStatus: row.aa_consent_status,
    approvedAmount: row.approved_amount != null ? Number(row.approved_amount) : null,
    approvedRoi: row.approved_roi != null ? Number(row.approved_roi) : null,
    approvedTenureMonths: row.approved_tenure_months != null ? Number(row.approved_tenure_months) : null,
    requiresGuarantor: row.requires_guarantor === 1,
    reasoningTrail: [],
    cibilReport: null,
    aaReport: null,
    graphThreadId: row.graph_thread_id,
    configVersion: row.config_version,
    compositeScore: suggested.composite_score ?? null,
    scorecard: suggested.scorecard || null,
    firedRules: suggested.fired_rules || [],
    passedRules: suggested.passed_rules || [],
    waitingAaRules: suggested.waiting_aa || [],
    notInCrifRules: suggested.not_in_crif || [],
    allRules: suggested.all_rules || [],
    notEvaluatedRules: suggested.not_evaluated || [],
    featureCoverage: suggested.feature_coverage || null,
    eligibleAmount: suggested.eligible_amount ?? null,
    eligibilityDecision: suggested.eligibility_decision ?? null,
    eligibilityAssessment: suggested.income_bureau_eligibility || null,
    engineResult: {
      phase: suggested.engine_phase || null,
      fired_rules: suggested.fired_rules || [],
      passed_rules: suggested.passed_rules || [],
      waiting_aa: suggested.waiting_aa || [],
      not_in_crif: suggested.not_in_crif || [],
      not_evaluated: suggested.not_evaluated || [],
      all_rules: suggested.all_rules || [],
      feature_coverage: suggested.feature_coverage || null,
      scorecard: suggested.scorecard || null,
      rule_pack_version: suggested.rule_pack_version || null,
      override_action: suggested.override_action || null,
      override_reasons: suggested.override_reasons || null,
      mapped_feature_count: suggested.mapped_feature_count ?? null,
      feature_vector_mode: suggested.feature_vector_mode || null,
      features: suggested.features || null,
    },
  };
}

async function resolveCreditApplicationId(applicationRef) {
  const raw = String(applicationRef || '').trim();
  if (/^\d+$/.test(raw)) return Number(raw);
  return resolveApplicationRef(raw);
}

async function getLatestCreditRunForRef(applicationRef, options = {}) {
  try {
    const view = String(options.view || 'detail').toLowerCase() === 'summary' ? 'summary' : 'detail';
    const applicationId = await resolveCreditApplicationId(applicationRef);

    const sql =
      view === 'summary'
        ? `SELECT id, loan_application_id, application_number, final_verdict, cibil_band,
                  aa_cleanliness, aa_consent_status, approved_amount, approved_roi,
                  approved_tenure_months, requires_guarantor, suggested_terms,
                  graph_thread_id, config_version
           FROM ${BRE_RUNS_TABLE}
           WHERE loan_application_id = ?
           ORDER BY id DESC
           LIMIT 1`
        : `SELECT id, loan_application_id, application_number, final_verdict, cibil_band,
                  aa_cleanliness, aa_consent_status, approved_amount, approved_roi,
                  approved_tenure_months, requires_guarantor, reasoning_trail, cibil_snapshot,
                  aa_snapshot, suggested_terms, graph_thread_id, config_version, created_at
           FROM ${BRE_RUNS_TABLE}
           WHERE loan_application_id = ?
           ORDER BY id DESC
           LIMIT 1`;

    const rows = await db.queryAll(sql, [applicationId]);
    const row = rows[0];
    if (!row) return null;

    let applicationNumber = options.applicationNumber || row.application_number || null;
    if (!applicationNumber && view === 'detail') {
      const application = await db.select(TABLES.LOAN_APPLICATIONS, 'lead_id, loan_account_number', 'id = ?', [applicationId]);
      applicationNumber = publicLoanRef(application) || applicationRef;
    }
    if (!applicationNumber) {
      applicationNumber = row.application_number || String(applicationRef);
    }

    const graphResult =
      view === 'summary'
        ? mapSummaryRowToGraphResult(row, applicationNumber, applicationId)
        : mapRowToGraphResult(row, applicationNumber, applicationId);

    return view === 'summary'
      ? formatCreditSummary(graphResult, row.id)
      : formatResponse(graphResult, row.id);
  } catch (err) {
    if (err?.code === 'ER_NO_SUCH_TABLE') {
      console.warn(`[CreditDecision] Table ${BRE_RUNS_TABLE} does not exist. Run migration 074_bre_credit_runs.sql.`);
      return null;
    }
    throw err;
  }
}

async function loadApplicationContext(applicationRef) {
  const applicationId = await resolveApplicationRef(applicationRef);
  const application = await db.select(TABLES.LOAN_APPLICATIONS, '*', 'id = ?', [applicationId]);
  if (!application) throw new Error('Application not found');
  const profile = await buildApplicantProfile(application);
  return { applicationId, application, profile };
}

async function sendAaConsentEmailForApplication(application, profile, hostedUrl) {
  if (!hostedUrl) {
    return { success: false, skipped: true, reason: 'no_hosted_url' };
  }

  const [user, profileRow] = await Promise.all([
    db.select(TABLES.USERS, 'email', 'id = ?', [application.user_id]),
    db.select(TABLES.USER_PROFILES, 'full_name, personal_email', 'user_id = ?', [application.user_id]),
  ]);

  const email = String(user?.email || profileRow?.personal_email || '').trim();
  if (!email) {
    console.warn(`[AA] No customer email for application ${application.id}`);
    return { success: false, skipped: true, reason: 'no_email' };
  }

  const appNumber =
    application.lead_id || application.loan_account_number || String(application.id);
  const name = profileRow?.full_name || profile?.name || 'Customer';

  return sendAaConsentLinkEmail(email, name, appNumber, hostedUrl);
}

/**
 * Start Digitap bank consent directly (generateurl) — does not re-run full BRE.
 * Use when staff need the AA link even if credit check finished bureau-only.
 */
async function forceStartAaConsentForRef(applicationRef, { sendEmail = true, forceNew = false } = {}) {
  const lockKey = `aa-consent:${applicationRef}`;
  return distributedLock.coalesce(lockKey, async () => {
    const aaConfig = getAaConfigStatus();
    if (!aaConfig.live) {
      const err = new Error(
        'Account Aggregator is not live on the server. Set DIGITAP_BANK_DATA_LIVE_ENABLED and credentials, then restart API.'
      );
      err.code = 'AA_NOT_LIVE';
      throw err;
    }

    const { application, profile } = await loadApplicationContext(applicationRef);
    const threadId = `app-${application.id}`;

    if (forceNew) {
      // Expire open pending sessions only — completed sessions keep their stored reports
      // until a new report is fetched for the fresh consent.
      await supersedePendingSessions(application.id);
    }

    let existing = forceNew ? null : await getActivePendingSession(application.id);
    if (existing?.provider_request_id) {
      // Re-check before handing the link back: Digitap may already show it cancelled or complete
      existing = (await syncAaSession(existing, { force: true })).session;
      const existingStatus = String(existing.status || '').toLowerCase();
      if (isGrantedLike(existing)) {
        invalidateCreditReportsCache(application.id);
        return {
          awaitingAaConsent: false,
          finalVerdict: null,
          hostedUrl: null,
          aaConsentId: existing.consent_id || existing.provider_request_id,
          aaConsentStatus: existingStatus,
          aaConsentExpiresAt: null,
          reused: true,
          alreadyGranted: true,
          aaConfig,
        };
      }
      const existingReason = digitapBankDataService.deriveAaSessionReason(existing);
      if (!['pending', 'in_progress'].includes(existingStatus) || existingReason === 'cancelled') {
        existing = null;
      }
    }
    if (!forceNew && existing?.hosted_url && existing?.provider_request_id) {
      console.info(
        `[AA] Reusing pending consent app=${applicationRef} request_id=${existing.provider_request_id}`
      );
      return {
        awaitingAaConsent: true,
        finalVerdict: 'AWAITING_AA_CONSENT',
        hostedUrl: existing.hosted_url,
        aaConsentId: existing.consent_id || existing.provider_request_id,
        aaConsentStatus: 'pending',
        aaConsentExpiresAt: existing.expires_at
          ? new Date(existing.expires_at).toISOString()
          : null,
        reused: true,
        aaConfig,
      };
    }

    const mobile = await resolveCustomerMobileForConsent(application.user_id);
    if (!mobile) {
      throw new Error(
        'Customer mobile number required for Digitap Bank Data consent. Add mobile on the customer profile (KYC / Personal details) and try again.'
      );
    }

    const clientRefNum = `AA-${application.id}-${Date.now()}`.slice(0, 50);
    const resp = await accountAggregatorService.createConsentRequest(
      application.user_id,
      mobile,
      'Loan Application',
      { clientRefNum }
    );
    if (!resp.success) {
      const err = new Error(resp.message || 'Digitap generateurl failed');
      err.code = resp.code || 'DIGITAP_BANK_GENERATE';
      err.httpStatus = resp.httpStatus;
      err.txnId = resp.txnId || null;
      err.requestId = resp.requestId || null;
      err.clientRefNum = resp.clientRefNum || null;
      throw err;
    }

    const consentId = resp.data?.requestId || resp.data?.consentId;
    const hostedUrl = resp.data?.hostedUrl || null;
    if (!consentId || !hostedUrl) {
      throw new Error('Digitap generateurl did not return request_id and hosted URL');
    }

    const timeoutMinutes = 30;
    const expiresAt = new Date(Date.now() + timeoutMinutes * 60 * 1000);

    await createAaSession({
      loanApplicationId: application.id,
      userId: application.user_id,
      consentId,
      graphThreadId: threadId,
      expiresAt,
      provider: 'digitap',
      providerRequestId: consentId,
      clientRefNum: resp.data?.clientRefNum || clientRefNum,
      hostedUrl,
      reportSubtype: config.digitapBankReportSubtype,
    });

    console.info(`[AA] Started bank consent app=${applicationRef} request_id=${consentId}`);

    if (sendEmail && hostedUrl) {
      sendAaConsentEmailForApplication(application, profile, hostedUrl).catch((err) => {
        console.error('[AA] Consent email failed:', err.message || err);
      });
    }

    return {
      awaitingAaConsent: true,
      finalVerdict: 'AWAITING_AA_CONSENT',
      hostedUrl,
      aaConsentId: consentId,
      aaConsentStatus: 'pending',
      aaConsentExpiresAt: expiresAt.toISOString(),
      reused: false,
      aaConfig,
    };
  });
}

async function resendAaConsentEmailForRef(applicationRef) {
  const { application, profile } = await loadApplicationContext(applicationRef);
  const session = await getLatestAaSession(application.id);
  const hostedUrl = session?.hosted_url;
  if (!hostedUrl) {
    throw new Error('No active AA consent link for this application');
  }

  const result = await sendAaConsentEmailForApplication(application, profile, hostedUrl);
  if (!result.success && !result.skipped) {
    throw new Error(result.error || 'Failed to send AA consent email');
  }

  return {
    emailSent: Boolean(result.success),
    skipped: Boolean(result.skipped),
    reason: result.reason || null,
  };
}

async function sendCrifOtpForRef(applicationRef) {
  const { application } = await loadApplicationContext(applicationRef);
  const { payloadBase } = await digitapCreditAnalyticsService.loadApplicantBundle(application.user_id);
  if (!payloadBase.mobile_no) {
    throw new Error('Customer mobile number not found — cannot send CRIF consent OTP');
  }
  const result = await authService.sendCrifConsentOtp(application.user_id, payloadBase.mobile_no);
  const masked = String(result.mobile).replace(/(\d{2})\d{6}(\d{2})/, '$1******$2');
  return {
    mobile: result.mobile,
    mobileMasked: masked,
    expiresIn: result.expiresIn,
  };
}

async function prepareCrifOverrides(application, crifOverrides = {}) {
  const merged = { ...(crifOverrides || {}) };
  // CRIF v1.1 does not use OTP — strip if staff/UI still sends it
  delete merged.otp;
  if (config.digitapCreditOtpField) delete merged[config.digitapCreditOtpField];
  return Object.keys(merged).length ? merged : null;
}

async function runCreditDecisionForRef(applicationRef, { createdBy = null, crifOverrides = null, forceCrif = false } = {}) {
  const lockKey = `credit-decision:${applicationRef}`;
  return distributedLock.coalesce(lockKey, async () => {
    const { application, profile } = await loadApplicationContext(applicationRef);
    const resolvedOverrides = await prepareCrifOverrides(application, crifOverrides || {});
    const initialState = buildInitialState(application, profile, {
      crifOverrides: resolvedOverrides,
      forceCrif: Boolean(forceCrif),
    });
    const threadId = `app-${application.id}`;

    let graphResult = await runCreditDecision(initialState, { threadId });
    graphResult.applicationRef = applicationRef;
    graphResult.applicationId = application.id;

    if (graphResult.finalVerdict === 'AWAITING_AA_CONSENT' || graphResult.aaConsentStatus === 'pending') {
      const runId = await persistBreCreditRun({ application, graphResult, createdBy });
      invalidateCreditReportsCache(application.id);
      if (graphResult.hostedUrl) {
        sendAaConsentEmailForApplication(application, profile, graphResult.hostedUrl).catch((err) => {
          console.error('[AA] Consent email failed:', err.message || err);
        });
      }
      return formatResponse(graphResult, runId);
    }

    if (graphResult.aaConsentStatus === 'granted' && !graphResult.aaReport) {
      graphResult = await runAaCompletion(graphResult);
      graphResult.applicationRef = applicationRef;
      graphResult.applicationId = application.id;
    }

    const runId = await persistBreCreditRun({ application, graphResult, createdBy });
    invalidateCreditReportsCache(application.id);
    // Credit REJECTED is advisory only — staff reject via Decision tab.
    return formatResponse(graphResult, runId);
  });
}

async function resumeCreditDecisionForRef(applicationRef, { createdBy = null } = {}) {
  const lockKey = `credit-decision:${applicationRef}`;
  return distributedLock.coalesce(lockKey, async () => {
    const { application, profile } = await loadApplicationContext(applicationRef);
    const session = await getEffectiveAaSession(application.id);
    if (!session) {
      throw new Error('No AA consent session found for this application');
    }

    const threadId = session.graph_thread_id || `app-${application.id}`;
    const aaReady = ['granted', 'report_ready'].includes(String(session.status || ''));
    const baseState = {
      ...buildInitialState(application, profile),
      graphThreadId: threadId,
      aaConsentId: session.consent_id,
      aaConsentStatus: aaReady ? 'granted' : 'pending',
    };

    let graphResult;

    // Report already stored (report_ready) or consent granted — map bank + run full BRE
    if (aaReady) {
      graphResult = await runAaCompletion({
        ...baseState,
        aaConsentStatus: 'granted',
      });
    } else {
      graphResult = await resumeCreditDecision(threadId, baseState);
      if (graphResult.aaConsentStatus === 'granted' && !graphResult.finalVerdict?.includes('APPROVED')) {
        graphResult = await runAaCompletion(graphResult);
      }
    }

    graphResult.applicationRef = applicationRef;
    graphResult.applicationId = application.id;

    const runId = await persistBreCreditRun({ application, graphResult, createdBy });
    invalidateCreditReportsCache(application.id);
    // Credit REJECTED is advisory only — staff reject via Decision tab.
    return formatResponse(graphResult, runId);
  });
}

function getAaConfigStatus() {
  const diag = getAaLiveDiagnostics();
  return {
    live: diag.live,
    reasons: diag.reasons,
    mockMode: diag.mockMode,
    bankDataLiveEnabled: diag.bankDataLiveEnabled,
    bankAuthMode: diag.bankAuthMode,
  };
}

function formatAaStatus(session, { latest = null, aaConfig, sessionCount = 1 } = {}) {
  const reportReady = sessionHasStoredReport(session);
  const expiresAtMs = session.expires_at ? new Date(session.expires_at).getTime() : null;
  const linkExpired = Number.isFinite(expiresAtMs) && expiresAtMs <= Date.now();
  let reason = digitapBankDataService.deriveAaSessionReason(session);
  if (reason === 'not_started' || reason === 'in_progress') {
    if (linkExpired) reason = 'expired';
  }
  return {
    status: session.status,
    reason,
    sessionId: session.id,
    isLatestSession: !latest || latest.id === session.id,
    sessionCount,
    consentId: session.consent_id || session.provider_request_id,
    requestId: session.provider_request_id,
    txnId: session.provider_txn_id,
    expiresAt: session.expires_at,
    linkExpired,
    initiatedAt: session.initiated_at || null,
    grantedAt: session.granted_at || null,
    webhookReceivedAt: session.webhook_received_at || null,
    reportFetchedAt: session.report_fetched_at || null,
    lastCheckedAt: getLastCheckedAt(session.id),
    attempts: attemptsFromSession(session),
    hostedUrl: session.hosted_url || null,
    graphThreadId: session.graph_thread_id,
    providerStatus: session.provider_status,
    providerCode: session.provider_code,
    reportReady,
    aaLive: true,
    aaConfig,
  };
}

async function getAaStatusForRef(applicationRef, { force = false } = {}) {
  const aaConfig = getAaConfigStatus();
  // AA not live — return terminal status immediately so frontend stops polling
  if (!aaConfig.live) {
    return {
      status: 'not_initiated',
      reason: 'not_started',
      consentId: null,
      expiresAt: null,
      hostedUrl: null,
      aaLive: false,
      aaConfig,
    };
  }

  const { application } = await loadApplicationContext(applicationRef);
  const synced = await syncApplicationAaSessions(application.id, { force });
  if (!synced.effective) {
    return {
      status: 'not_initiated',
      reason: 'not_started',
      consentId: null,
      expiresAt: null,
      hostedUrl: null,
      aaLive: true,
      aaConfig,
    };
  }

  if (synced.reportFetched || synced.becameGranted) {
    invalidateCreditReportsCache(application.id);
    // Found by a status poll (no webhook) — move the credit decision past "waiting for consent"
    handleAaSessionReady(synced.effective).catch((err) => {
      console.error('[AA Status] ready handler failed:', err.message);
    });
  }

  return formatAaStatus(synced.effective, {
    latest: synced.latest,
    aaConfig,
    sessionCount: synced.sessions.length,
  });
}

/**
 * Session just became granted / got its report outside a staff request (webhook follow-up,
 * reconcile worker): refresh caches, persist onboarding bank row and resume the credit
 * decision if it is still waiting on bank consent.
 */
async function handleAaSessionReady(session) {
  if (!session?.loan_application_id) return { resumed: false };
  const applicationId = session.loan_application_id;
  invalidateCreditReportsCache(applicationId);

  if (sessionHasStoredReport(session)) {
    try {
      await persistOnboardingAaFromSession(applicationId, session.user_id);
    } catch (err) {
      console.error('[AA Ready] onboarding bank persist failed:', err.message);
    }
    try {
      const { tryAutoSubmitReloan } = require('../../loan/services/application/reloanService');
      await tryAutoSubmitReloan(applicationId);
    } catch (err) {
      console.error('[Reloan] auto-submit after AA ready failed:', err.message);
    }
  }

  const lastRun = await db.query(
    `SELECT final_verdict, aa_consent_status FROM ${BRE_RUNS_TABLE}
     WHERE loan_application_id = ? ORDER BY id DESC LIMIT 1`,
    [applicationId]
  );
  const verdict = String(lastRun?.final_verdict || '').toUpperCase();
  const waitingOnAa =
    verdict === 'AWAITING_AA_CONSENT' ||
    verdict === 'AA_CONSENT_TIMEOUT' ||
    ['pending', 'denied', 'timeout'].includes(String(lastRun?.aa_consent_status || '').toLowerCase());
  if (!lastRun || !waitingOnAa) return { resumed: false };

  const application = await db.select(
    TABLES.LOAN_APPLICATIONS,
    'id, lead_id, loan_account_number',
    'id = ?',
    [applicationId]
  );
  if (!application) return { resumed: false };
  const ref = digioReferenceId(application, application.id);
  try {
    console.log(`[AA Ready] Auto-resuming credit decision for ${ref}`);
    await resumeCreditDecisionForRef(ref);
    return { resumed: true };
  } catch (err) {
    console.error(`[AA Ready] Auto-resume failed for ${ref}:`, err.message);
    return { resumed: false, error: err.message };
  }
}

/**
 * Persist aa_fetch bank statement + complete bank_statement step for onboarding
 * without running admin credit-decision resume / BRE.
 */
async function persistOnboardingAaFromSession(applicationId, userId) {
  if (!applicationId || !userId) {
    return { persisted: false, reason: 'missing_ids' };
  }

  const session = await getEffectiveAaSession(applicationId);
  if (!sessionHasStoredReport(session)) {
    return { persisted: false, reason: 'no_report' };
  }
  if (!session.raw_report_json) {
    session.raw_report_json = await loadAaSessionReportJson(session.id);
  }
  if (!session.raw_report_json) {
    return { persisted: false, reason: 'no_report' };
  }

  const existing = await db.select(
    TABLES.BANK_STATEMENTS,
    'id, fetch_type, analysis_status',
    'user_id = ? AND loan_application_id = ?',
    [userId, applicationId]
  );
  if (
    existing?.fetch_type === 'aa_fetch' &&
    String(existing.analysis_status || '').toLowerCase() === 'completed'
  ) {
    return { persisted: true, already: true };
  }

  let raw = session.raw_report_json;
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      return { persisted: false, reason: 'invalid_raw_report' };
    }
  }

  const normalized = normalizeDigitapBankReport(raw);
  const aaReport = normalized.ready
    ? normalized.aaReport
    : {
        avg_balance: 0,
        bounce_count: 0,
        negative_balance_days: 0,
        salary_credit_consistency_pct: 0,
        flagged_categories_found: [],
        estimated_monthly_income: 0,
        mapping_pending: true,
      };

  const { persistAaBankStatement } = require('../graph/nodes');
  await persistAaBankStatement(
    {
      userId,
      applicationId,
      aaConsentId: session.consent_id || session.provider_request_id,
    },
    aaReport,
    {
      mappingPending: !normalized.ready,
      aaConsentId: session.consent_id || session.provider_request_id,
      // Customer must still upload salary slip before bank_statement step completes
      skipStepComplete: true,
    }
  );

  return {
    persisted: true,
    mappingPending: !normalized.ready,
    mappingReason: normalized.ready ? null : normalized.reason || null,
  };
}

async function assertCustomerOwnsApplication(userId, applicationRefOrId) {
  const applicationId = await resolveApplicationRef(applicationRefOrId);
  const application = await db.select(
    TABLES.LOAN_APPLICATIONS,
    'id, user_id, lead_id, loan_account_number',
    'id = ?',
    [applicationId]
  );
  if (!application || Number(application.user_id) !== Number(userId)) {
    const err = new Error('Application not found');
    err.statusCode = 404;
    throw err;
  }
  return application;
}

/**
 * Customer (or staff assisted) starts Digitap AA for their own application.
 * Reuses pending session; does not send staff email by default.
 */
async function initiateAaForCustomer(userId, applicationRefOrId, { sendEmail = false } = {}) {
  const application = await assertCustomerOwnsApplication(userId, applicationRefOrId);
  const ref = digioReferenceId(application, application.id);
  const result = await forceStartAaConsentForRef(ref, { sendEmail: Boolean(sendEmail) });
  return {
    ...result,
    applicationId: application.id,
    applicationRef: ref,
  };
}

/**
 * Customer AA status poll — retrieve report if needed, then persist bank onboarding.
 */
async function getAaStatusForCustomer(userId, applicationRefOrId) {
  const application = await assertCustomerOwnsApplication(userId, applicationRefOrId);
  const ref = digioReferenceId(application, application.id);
  const status = await getAaStatusForRef(ref);

  let onboarding = null;
  const readyLike =
    status.reportReady ||
    ['granted', 'report_ready'].includes(String(status.status || '').toLowerCase());

  if (readyLike) {
    try {
      onboarding = await persistOnboardingAaFromSession(application.id, application.user_id);
    } catch (err) {
      console.error('[AA Customer] onboarding persist failed:', err.message);
      onboarding = { persisted: false, reason: err.message };
    }
  }

  // Also treat an already-stored AA bank row as persisted (e.g. webhook beat this poll)
  let bankPersisted = Boolean(onboarding?.persisted);
  if (!bankPersisted) {
    try {
      const existing = await db.select(
        TABLES.BANK_STATEMENTS,
        'id, fetch_type, analysis_status',
        'user_id = ? AND loan_application_id = ?',
        [application.user_id, application.id]
      );
      bankPersisted =
        existing?.fetch_type === 'aa_fetch' &&
        String(existing.analysis_status || '').toLowerCase() === 'completed';
      if (bankPersisted && !onboarding) {
        onboarding = { persisted: true, already: true };
      }
    } catch {
      /* ignore */
    }
  }

  return {
    ...status,
    applicationId: application.id,
    applicationRef: ref,
    bankPersisted,
    onboarding,
  };
}

const AA_HARD_FAIL_STATUSES = new Set([
  'denied',
  'failed',
  'timeout',
  'expired',
  'rejected',
]);

/**
 * Customer workflow gate: AA consent must exist and not be hard-failed.
 * Does NOT require the bank report to be retrieved/persisted yet.
 */
async function assertAaConsentAcceptedForOnboarding(applicationId, userId) {
  if (!applicationId || !userId) {
    return { ok: false, reason: 'missing_ids', status: null, syncing: false };
  }

  await assertCustomerOwnsApplication(userId, applicationId);
  const session = await getEffectiveAaSession(applicationId);
  if (!session) {
    return { ok: false, reason: 'no_aa_session', status: 'not_initiated', syncing: false };
  }

  const status = String(session.status || '').toLowerCase();
  if (AA_HARD_FAIL_STATUSES.has(status)) {
    return { ok: false, reason: 'aa_failed', status, syncing: false, session };
  }

  const reportReady = sessionHasStoredReport(session);
  return {
    ok: true,
    reason: null,
    status: status || 'pending',
    syncing: !reportReady,
    session,
  };
}

/**
 * Ensure a lightweight aa_fetch bank row exists while the report syncs in the background.
 * Staff BRE readers already treat non-completed analysis as unavailable.
 */
async function upsertAaPendingBankStub(applicationId, userId, session = null) {
  const existing = await db.select(
    TABLES.BANK_STATEMENTS,
    'id, fetch_type, analysis_status, statement_url, bank_name, account_number, uploaded_at, created_at, loan_application_id',
    'user_id = ? AND loan_application_id = ?',
    [userId, applicationId]
  );

  if (
    existing?.fetch_type === 'aa_fetch' &&
    String(existing.analysis_status || '').toLowerCase() === 'completed'
  ) {
    return existing;
  }

  const aaConsentId =
    session?.consent_id || session?.provider_request_id || existing?.aa_consent_id || null;

  const payload = {
    user_id: userId,
    loan_application_id: applicationId,
    fetch_type: 'aa_fetch',
    analysis_status: 'pending',
    aa_consent_id: aaConsentId,
    updated_at: new Date(),
  };

  if (existing?.id) {
    // Do not downgrade a completed row; only stamp pending AA metadata when still incomplete
    if (String(existing.analysis_status || '').toLowerCase() !== 'completed') {
      const patch = {
        fetch_type: 'aa_fetch',
        analysis_status: existing.analysis_status || 'pending',
        updated_at: new Date(),
      };
      if (aaConsentId) patch.aa_consent_id = aaConsentId;
      await db.update(TABLES.BANK_STATEMENTS, patch, 'id = ?', [existing.id]);
    }
  } else {
    await db.insert(TABLES.BANK_STATEMENTS, { ...payload, created_at: new Date() });
  }

  return (
    (await db.select(
      TABLES.BANK_STATEMENTS,
      'id, fetch_type, analysis_status, statement_url, bank_name, account_number, uploaded_at, created_at, loan_application_id',
      'user_id = ? AND loan_application_id = ?',
      [userId, applicationId]
    )) || null
  );
}

/**
 * completeStep(aa_with_salary): accept non-failed AA consent, best-effort persist report,
 * otherwise leave a pending stub. Never blocks the customer on sync lag.
 */
async function prepareAaOnboardingForStepComplete(applicationId, userId) {
  const consent = await assertAaConsentAcceptedForOnboarding(applicationId, userId);
  if (!consent.ok) {
    return consent;
  }

  let bankStatement = null;
  let persisted = false;

  try {
    const ensured = await ensureOnboardingAaPersisted(applicationId, userId);
    persisted = Boolean(ensured?.persisted);
    bankStatement = ensured?.bankStatement || null;
  } catch (err) {
    console.warn(
      '[AA Onboarding] best-effort persist during completeStep failed:',
      err.message
    );
  }

  if (!persisted || !bankStatement) {
    bankStatement = await upsertAaPendingBankStub(applicationId, userId, consent.session);
  }

  return {
    ok: true,
    reason: null,
    status: consent.status,
    syncing: !persisted,
    persisted,
    bankStatement,
  };
}

/**
 * Ensure AA report is retrieved + bank statement row persisted for onboarding.
 * Used by customer completeStep(aa_with_salary) best-effort path.
 */
async function ensureOnboardingAaPersisted(applicationId, userId) {
  if (!applicationId || !userId) {
    return { persisted: false, reason: 'missing_ids' };
  }

  const existing = await db.select(
    TABLES.BANK_STATEMENTS,
    'id, fetch_type, analysis_status, statement_url, bank_name, account_number, uploaded_at, created_at, loan_application_id',
    'user_id = ? AND loan_application_id = ?',
    [userId, applicationId]
  );
  if (
    existing?.fetch_type === 'aa_fetch' &&
    String(existing.analysis_status || '').toLowerCase() === 'completed'
  ) {
    return { persisted: true, already: true, bankStatement: existing };
  }

  // Force status poll path (retrieve report into session) via getAaStatusForRef
  const application = await db.select(
    TABLES.LOAN_APPLICATIONS,
    'id, user_id, lead_id, loan_account_number',
    'id = ?',
    [applicationId]
  );
  if (application) {
    const ref = digioReferenceId(application, application.id);
    await getAaStatusForRef(ref);
  }

  const onboarding = await persistOnboardingAaFromSession(applicationId, userId);
  if (!onboarding?.persisted) {
    return onboarding || { persisted: false, reason: 'persist_failed' };
  }

  const row = await db.select(
    TABLES.BANK_STATEMENTS,
    'id, fetch_type, analysis_status, statement_url, bank_name, account_number, uploaded_at, created_at, loan_application_id',
    'user_id = ? AND loan_application_id = ?',
    [userId, applicationId]
  );
  return { ...onboarding, bankStatement: row || null };
}

/**
 * Digitap TRANSACTION_COMPLETE webhook.
 * Never trust callback status alone — verify via statusCheck.
 */
async function handleAaWebhook({ headers = {}, body = {}, rawBody = null } = {}) {
  const callbackType = String(
    headers['x-digitap-callback-type'] ||
      headers['X-Digitap-Callback-Type'] ||
      body.callback_type ||
      ''
  ).toUpperCase();

  if (callbackType && callbackType !== 'TRANSACTION_COMPLETE') {
    return { accepted: false, reason: 'unsupported_callback_type', resume: false };
  }

  const nested = {
    ...(body.model && typeof body.model === 'object' ? body.model : {}),
    ...(body.data && typeof body.data === 'object' ? body.data : {}),
  };
  const pick = (...keys) => {
    for (const k of keys) {
      if (body[k] != null && body[k] !== '') return String(body[k]);
    }
    for (const k of keys) {
      if (nested[k] != null && nested[k] !== '') return String(nested[k]);
    }
    return null;
  };
  const providerRequestId = pick('request_id', 'requestId', 'consentId', 'consent_id');
  const providerTxnId = pick('txn_id', 'txnId', 'transID');
  const clientRefNum = pick('client_ref_num', 'clientRefNum');

  if (!providerRequestId && !providerTxnId && !clientRefNum) {
    return { accepted: false, reason: 'missing_request_id', resume: false };
  }

  let session = providerRequestId ? await getSessionByProviderRequestId(providerRequestId) : null;
  if (!session && providerTxnId) session = await getSessionByProviderTxnId(providerTxnId);
  if (!session && clientRefNum) session = await getSessionByClientRefNum(clientRefNum);

  const eventRequestKey =
    providerRequestId ||
    session?.provider_request_id ||
    `ref:${providerTxnId || clientRefNum}`;
  const { inserted, eventId, reprocess } = await recordWebhookEvent({
    providerRequestId: eventRequestKey,
    providerTxnId,
    callbackType: callbackType || 'TRANSACTION_COMPLETE',
    payload: body,
    loanApplicationId: session?.loan_application_id || null,
  });

  if (!inserted && !reprocess) {
    return {
      accepted: true,
      duplicate: true,
      resume: false,
      session,
    };
  }

  if (!session) {
    await markWebhookProcessed(eventId, 'no_session');
    return { accepted: true, resume: false, reason: 'unknown_request_id' };
  }

  await updateAaSession(session.id, {
    webhook_received_at: new Date(),
    callback_type: callbackType || 'TRANSACTION_COMPLETE',
  });

  // Verify with statuscheck — do not trust callback alone
  const sync = await syncAaSession(session, { force: true });
  if (sync.error && !sync.checked) {
    console.error('[AA Webhook] statuscheck verification failed:', sync.error.message);
    await markWebhookProcessed(eventId, 'verify_failed');
    scheduleAaFollowUpChecks(session.id, handleAaSessionReady);
    return { accepted: true, resume: false, session, reason: 'verify_failed' };
  }

  const synced = sync.session;
  const status = String(synced.status || '').toLowerCase();
  const granted = isGrantedLike(synced);

  if (granted || sync.reportFetched) {
    invalidateCreditReportsCache(synced.loan_application_id);
  }
  if (sessionHasStoredReport(synced)) {
    // Customer onboarding: persist bank row without waiting for admin BRE resume
    try {
      await persistOnboardingAaFromSession(synced.loan_application_id, synced.user_id);
    } catch (persistErr) {
      console.error('[AA Webhook] onboarding bank persist failed:', persistErr.message);
    }
    try {
      const { tryAutoSubmitReloan } = require('../../loan/services/application/reloanService');
      await tryAutoSubmitReloan(synced.loan_application_id);
    } catch (reloanErr) {
      console.error('[Reloan] auto-submit after AA webhook failed:', reloanErr.message);
    }
  }

  if (!granted && ['pending', 'in_progress'].includes(status)) {
    // Digitap often calls back before statuscheck shows ReportGenerated — re-check shortly
    await markWebhookProcessed(eventId, 'pending');
    scheduleAaFollowUpChecks(synced.id, handleAaSessionReady);
  } else {
    await markWebhookProcessed(eventId, 'processed');
  }

  const shouldResume = granted || status === 'denied';
  return {
    accepted: true,
    duplicate: false,
    reprocessed: Boolean(reprocess),
    resume: shouldResume,
    session: synced,
  };
}

async function getCrifReportForRef(applicationRef) {
  const applicationId = await resolveApplicationRef(applicationRef);
  const cacheKey = `bureau:summary:v2:${applicationId}`;

  try {
    const cached = await redis.get(cacheKey);
    if (cached && typeof cached === 'object') return cached;
  } catch {
    /* ignore cache read errors */
  }

  const application = await db.select(TABLES.LOAN_APPLICATIONS, 'id, user_id', 'id = ?', [applicationId]);
  if (!application) throw new Error('Application not found');

  const summary = await digitapCreditAnalyticsService.getMaskedCrifSummary(
    application.user_id,
    application.id
  );

  if (summary) {
    redis.set(cacheKey, summary, { ex: BUREAU_SUMMARY_CACHE_SEC }).catch(() => {});
  }
  return summary;
}

const CRIF_DETAIL_L1 = new Map();
const CRIF_DETAIL_TTL_MS = 120_000;
const BANK_REPORT_L1 = new Map();
const BANK_REPORT_TTL_MS = 120_000;

function invalidateCreditReportsCache(applicationId) {
  if (!applicationId) return;
  const appKey = String(applicationId);
  for (const k of CRIF_DETAIL_L1.keys()) {
    if (k.startsWith(`${appKey}:`)) CRIF_DETAIL_L1.delete(k);
  }
  for (const k of BANK_REPORT_L1.keys()) {
    if (k.startsWith(`${appKey}:`)) BANK_REPORT_L1.delete(k);
  }
  redis.del(`crif:detail:${appKey}`, `crif:detail:v2:${appKey}`).catch(() => {});
  redis.del(`bank:report:${appKey}`, `bank:report:slim:${appKey}`).catch(() => {});
  redis.del(`bureau:summary:${appKey}`, `bureau:summary:v2:${appKey}`).catch(() => {});
  redis.del(`bureau:identity:${appKey}`, `bureau:identity:v1:${appKey}`).catch(() => {});
}

/**
 * Slim CRIF identity variations for Fraud — no raw_report_json on the hot path.
 */
async function getCrifIdentityForRef(applicationRef) {
  const applicationId = await resolveApplicationRef(applicationRef);
  const cacheKey = `bureau:identity:v1:${applicationId}`;

  try {
    const cached = await redis.get(cacheKey);
    if (cached && typeof cached === 'object') return cached;
    if (typeof cached === 'string') {
      try {
        return JSON.parse(cached);
      } catch {
        /* ignore */
      }
    }
  } catch {
    /* ignore cache read errors */
  }

  const application = await db.select(TABLES.LOAN_APPLICATIONS, 'id, user_id', 'id = ?', [applicationId]);
  if (!application) throw new Error('Application not found');

  const data = await digitapCreditAnalyticsService.getCrifIdentityVariations(
    application.user_id,
    application.id
  );

  if (data) {
    redis.set(cacheKey, data, { ex: BUREAU_SUMMARY_CACHE_SEC }).catch(() => {});
  }
  return data;
}

async function getCrifDetailForRef(applicationRef) {
  const applicationId = await resolveApplicationRef(applicationRef);
  const appKey = String(applicationId);
  const now = Date.now();

  const l1 = CRIF_DETAIL_L1.get(`${appKey}:detail:v2`);
  if (l1 && now - l1.timestamp < CRIF_DETAIL_TTL_MS) {
    return l1.data;
  }

  try {
    const cachedRedis = await redis.get(`crif:detail:v2:${appKey}`);
    if (cachedRedis) {
      const parsed = typeof cachedRedis === 'string' ? JSON.parse(cachedRedis) : cachedRedis;
      CRIF_DETAIL_L1.set(`${appKey}:detail:v2`, { data: parsed, timestamp: now });
      return parsed;
    }
  } catch {}

  const application = await db.select(TABLES.LOAN_APPLICATIONS, 'id, user_id', 'id = ?', [applicationId]);
  if (!application) throw new Error('Application not found');

  const detail = await digitapCreditAnalyticsService.getFullCrifDetail(
    application.user_id,
    application.id
  );

  if (detail) {
    CRIF_DETAIL_L1.set(`${appKey}:detail:v2`, { data: detail, timestamp: now });
    redis.set(`crif:detail:v2:${appKey}`, JSON.stringify(detail), 'EX', 300).catch(() => {});
  }

  return detail;
}

async function getCrifPdfUrlForRef(applicationRef, reportId) {
  const { application } = await loadApplicationContext(applicationRef);
  return digitapCreditAnalyticsService.getCrifPdfSignedUrl(reportId, {
    userId: application.user_id,
    expiresInSeconds: 300,
  });
}

async function getVioCibilReportForRef(applicationRef) {
  const { application } = await loadApplicationContext(applicationRef);
  return vioCibilService.getLatestReport(application.user_id, application.id);
}

async function fetchVioCibilReportForRef(applicationRef) {
  const { application } = await loadApplicationContext(applicationRef);
  const referenceId =
    application.lead_id ||
    application.loan_account_number ||
    digioReferenceId(application, application.id) ||
    String(application.id);
  return vioCibilService.fetchAndStoreReport({
    userId: application.user_id,
    applicationId: application.id,
    referenceId,
  });
}

/** Re-parse stored Vio raw_json — no live bureau call / no charge. */
async function rebuildVioCibilReportForRef(applicationRef) {
  const { application } = await loadApplicationContext(applicationRef);
  return vioCibilService.rebuildFromStoredRaw(application.user_id, application.id);
}

function slimBankNormalized(normalized) {
  if (!normalized || typeof normalized !== 'object') return normalized;
  const next = { ...normalized };
  delete next.raw_report;
  delete next.analysis_report;
  // Keep lender_analysis for AA / Bank Data tab
  return next;
}

async function ensureLenderAnalysisOnNormalized(normalized, userId, storedLenderAnalysis = null) {
  if (!normalized || typeof normalized !== 'object') return normalized;
  const hasTxns =
    Array.isArray(normalized.ui?.recent_transactions) &&
    normalized.ui.recent_transactions.length > 0;

  let customerName = '';
  let companyName = '';
  try {
    if (userId) {
      const profile = await db.select(
        TABLES.USER_PROFILES,
        'full_name, company_name',
        'user_id = ?',
        [userId]
      );
      customerName = profile?.full_name || '';
      companyName = profile?.company_name || '';
    }
  } catch (_) {
    /* non-blocking */
  }

  if (hasTxns) {
    // Recompute on read so AA tab always shows current registry (fast, in-process).
    delete normalized.lender_analysis;
    try {
      attachLenderAnalysisToAaReport(normalized, customerName, { includeRows: false });
    } catch (err) {
      console.warn('[BankReport] lender analysis failed:', err.message);
    }
  } else if (!normalized.lender_analysis && storedLenderAnalysis) {
    normalized.lender_analysis = storedLenderAnalysis;
  }

  // Employer-matched last-3 salary credits for CAM prefill (never writes CAM DB).
  try {
    attachSalaryCamSuggestion(normalized, companyName);
  } catch (err) {
    console.warn('[BankReport] salary cam suggestion failed:', err.message);
  }

  return normalized;
}

async function getBankReportForRef(applicationRef) {
  const applicationId = await resolveApplicationRef(applicationRef);
  const appKey = String(applicationId);
  const now = Date.now();

  const { application } = await loadApplicationContext(applicationRef);

  const l1 = BANK_REPORT_L1.get(`${appKey}:report:slim`);
  if (l1 && now - l1.timestamp < BANK_REPORT_TTL_MS) {
    if (l1.data?.normalized) {
      await ensureLenderAnalysisOnNormalized(l1.data.normalized, application.user_id);
    }
    return l1.data;
  }

  try {
    const cachedRedis = await redis.get(`bank:report:slim:${appKey}`);
    if (cachedRedis) {
      const parsed = typeof cachedRedis === 'string' ? JSON.parse(cachedRedis) : cachedRedis;
      if (parsed?.normalized) {
        await ensureLenderAnalysisOnNormalized(parsed.normalized, application.user_id);
      }
      BANK_REPORT_L1.set(`${appKey}:report:slim`, { data: parsed, timestamp: now });
      return parsed;
    }
  } catch {}

  const session = await getEffectiveAaSession(application.id);
  let rawJson = session?.raw_report_json || null;
  if (!rawJson && sessionHasStoredReport(session)) {
    rawJson = await loadAaSessionReportJson(session.id);
  }
  if (!rawJson) {
    return { available: false, normalized: null };
  }
  const raw =
    typeof rawJson === 'string'
      ? JSON.parse(rawJson)
      : rawJson;
  const bankRow = await db.query(
    `SELECT analysis_report, avg_monthly_balance, bounce_count FROM ${TABLES.BANK_STATEMENTS}
     WHERE loan_application_id = ? ORDER BY id DESC LIMIT 1`,
    [application.id]
  );
  const storedAnalysis = parseJsonField(bankRow?.analysis_report) || {};
  const storedNormalized =
    bankRow || Object.keys(storedAnalysis).length
      ? {
          ...storedAnalysis,
          avg_balance:
            storedAnalysis.avg_balance ?? bankRow?.avg_monthly_balance ?? null,
          bounce_count: storedAnalysis.bounce_count ?? bankRow?.bounce_count ?? null,
        }
      : null;

  // Live normalize from raw so AA tab metrics/tables work even before remapped BRE
  const live = normalizeDigitapBankReport(raw);
  const liveMetrics = live.ready
    ? {
        ...live.aaReport,
        mapping_pending: false,
        ui: live.ui || live.aaReport?.ui || null,
      }
    : null;

  const fromDb =
    storedNormalized && typeof storedNormalized === 'object'
      ? {
          avg_balance: storedNormalized.avg_balance ?? null,
          bounce_count: storedNormalized.bounce_count ?? null,
          negative_balance_days: storedNormalized.negative_balance_days ?? null,
          salary_credit_consistency_pct: storedNormalized.salary_credit_consistency_pct ?? null,
          estimated_monthly_income: storedNormalized.estimated_monthly_income ?? null,
          flagged_categories_found: storedNormalized.flagged_categories_found || [],
          mapping_pending: Boolean(storedNormalized.mapping_pending),
          source_shape: storedNormalized.source_shape || null,
          ui: storedNormalized.ui || null,
          lender_analysis: storedNormalized.lender_analysis || null,
        }
      : null;

  const normalized = liveMetrics || fromDb || null;

  if (normalized && live.ui) {
    normalized.ui = live.ui;
  }
  if (normalized && liveMetrics) {
    Object.assign(normalized, {
      avg_balance: liveMetrics.avg_balance,
      bounce_count: liveMetrics.bounce_count,
      negative_balance_days: liveMetrics.negative_balance_days,
      salary_credit_consistency_pct: liveMetrics.salary_credit_consistency_pct,
      estimated_monthly_income: liveMetrics.estimated_monthly_income,
      flagged_categories_found: liveMetrics.flagged_categories_found,
      mapping_pending: false,
    });
    // Live metrics rebuild may drop stored lender_analysis — restore then recompute if needed
    if (!normalized.lender_analysis && fromDb?.lender_analysis) {
      normalized.lender_analysis = fromDb.lender_analysis;
    }
  }

  await ensureLenderAnalysisOnNormalized(
    normalized,
    application.user_id,
    storedAnalysis.lender_analysis || null
  );

  const result = {
    available: true,
    status: session.status,
    reportFetchedAt: session.report_fetched_at,
    normalized: slimBankNormalized(normalized),
    mappingReady: Boolean(live.ready),
    mappingReason: live.ready ? null : live.reason,
  };

  BANK_REPORT_L1.set(`${appKey}:report:slim`, { data: result, timestamp: now });
  redis.set(`bank:report:slim:${appKey}`, JSON.stringify(result), 'EX', 300).catch(() => {});

  return result;
}

async function runCreditDecisionForApplicationId(applicationId, opts = {}) {
  const application = await db.select(
    TABLES.LOAN_APPLICATIONS,
    'id, lead_id, loan_account_number',
    'id = ?',
    [applicationId]
  );
  if (!application) {
    throw new Error('Application not found');
  }
  const ref = digioReferenceId(application, applicationId);
  return runCreditDecisionForRef(ref, opts);
}

module.exports = {
  runCreditDecisionForRef,
  sendCrifOtpForRef,
  resumeCreditDecisionForRef,
  resendAaConsentEmailForRef,
  getAaConfigStatus,
  forceStartAaConsentForRef,
  getAaStatusForRef,
  handleAaSessionReady,
  getLatestCreditRunForRef,
  handleAaWebhook,
  getCrifReportForRef,
  getCrifIdentityForRef,
  getCrifDetailForRef,
  getCrifPdfUrlForRef,
  getVioCibilReportForRef,
  fetchVioCibilReportForRef,
  rebuildVioCibilReportForRef,
  getBankReportForRef,
  invalidateCreditReportsCache,
  runCreditDecisionForApplicationId,
  initiateAaForCustomer,
  getAaStatusForCustomer,
  persistOnboardingAaFromSession,
  ensureOnboardingAaPersisted,
  assertAaConsentAcceptedForOnboarding,
  prepareAaOnboardingForStepComplete,
  upsertAaPendingBankStub,
  formatResponse,
  formatCreditSummary,
  BRE_RUNS_TABLE,
};
