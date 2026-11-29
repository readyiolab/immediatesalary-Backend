const db = require('../../../config/database');
const TABLES = require('../../../config/tables');
const config = require('../../../config/dotenvConfig');
const cibilService = require('../../../services/credit/cibilService');
const { isRepeatApplication } = require('../../../services/credit/repeatApplication');
const { accountAggregatorService } = require('../../../services/bank/externalApiService');
const digitapBankDataService = require('../../../services/account-aggregator/digitapBankDataService');
const { loadBreConfig } = require('../services/breConfigService');
const { loadBestCibilReport, loadStoredHit101 } = require('../services/deterministicReaders');
const { getLoanTerms, assessAaCleanliness } = require('../utils/decisionHelpers');
const { normalizeCibilFromDb } = require('../utils/cibilNormalizer');
const {
  evaluateBureauPhase,
  evaluateFullPhase,
} = require('../engines/tieredRuleEngine');
const { fetchMockCibilReport } = require('../integrations/mockCibilClient');
const {
  initiateMockAaConsent,
  checkMockConsentStatus,
  fetchMockAaReport,
} = require('../integrations/mockAaClient');
const {
  normalizeDigitapBankReport,
} = require('../integrations/digitapBankReportNormalizer');
const {
  attachLenderAnalysisToAaReport,
} = require('../../../services/bank/statement-analyzer');
const {
  createAaSession,
  updateAaSessionStatus,
  updateAaSession,
  applyMappedStatus,
  getEffectiveAaSession,
  loadAaSessionReportJson,
  getActivePendingSession,
} = require('../services/aaConsentService');
const { syncAaSession } = require('../services/aaSessionSync');
const { resolveCustomerMobileForConsent } = require('../utils/customerMobile');

const { isDigitapAaMock } = require('../../../services/digitap/digitapAaMode');
const { updateApplicationStep, STEP_STATUS } = require('../../loan/services/application/loanService');
const BRE_MOCK_CIBIL =
  process.env.BRE_MOCK_CIBIL === 'true' && process.env.NODE_ENV !== 'production';

function nowIso() {
  return new Date().toISOString();
}

function appendTrail(state, message) {
  return [...(state.reasoningTrail || []), message];
}

function appendTrailMany(state, messages) {
  return [...(state.reasoningTrail || []), ...(messages || [])];
}

function describeCibilFetch(report) {
  if (report?.bureau_pull_failed) {
    return 'Credit bureau pull failed — no CRIF report received.';
  }
  if (report?.is_new_to_credit || (report?.score == null && Number(report?.provider_result_code) === 102)) {
    return 'Credit bureau checked. Customer is new to credit (no score on file yet).';
  }
  if (report?.score == null) {
    return 'Credit bureau checked. No usable score on file.';
  }
  return `Credit bureau checked. CIBIL score is ${report.score}.`;
}

function engineContext(state) {
  return {
    declared_monthly_income: state.declaredMonthlyIncome,
    requested_amount: state.requestedAmount,
    product: state.loanProduct,
  };
}

function applyEngineState(engine) {
  return {
    cibilBand: engine.cibilBand,
    bureauRedFlagHit: Boolean(engine.bureauRedFlagHit),
    bureauRedFlagReason: engine.bureauRedFlagReason || null,
    engineRoute: engine.route,
    engineResult: {
      phase: engine.phase,
      route: engine.route,
      route_reason: engine.route_reason,
      fired_rules: engine.fired_rules,
      passed_rules: engine.passed_rules || [],
      waiting_aa: engine.waiting_aa || [],
      not_in_crif: engine.not_in_crif || [],
      not_evaluated: engine.not_evaluated,
      all_rules: engine.all_rules || [],
      feature_coverage: engine.feature_coverage || null,
      scorecard: engine.scorecard,
      not_evaluated_features: engine.not_evaluated_features,
      rule_pack_version: engine.rule_pack_version,
      features: engine.features || null,
      feature_availability: engine.feature_availability || null,
      feature_schema_version: engine.feature_schema_version || null,
      override_action: engine.override_action || null,
      override_reasons: engine.override_reasons || null,
      override_fired: engine.override_fired || null,
      mapped_feature_count: engine.mapped_feature_count ?? null,
      feature_vector_mode: engine.feature_vector_mode || null,
    },
    firedRules: engine.fired_rules || [],
    passedRules: engine.passed_rules || [],
    waitingAaRules: engine.waiting_aa || [],
    notInCrifRules: engine.not_in_crif || [],
    allRules: engine.all_rules || [],
    notEvaluatedRules: engine.not_evaluated || [],
    featureCoverage: engine.feature_coverage || null,
    compositeScore: engine.scorecard?.composite_score ?? null,
    scorecard: engine.scorecard || null,
    aaCleanliness: engine.aaCleanliness || null,
  };
}

async function nodeLoadConfig(state) {
  const nbfcId = state.nbfcId || process.env.NBFC_PARTNER_ID || 'LENDIGO_MICROCARE';
  const config = await loadBreConfig(nbfcId);
  const packVer = config.rule_pack_version || config.rulePack?.meta?.version;
  return {
    nbfcId,
    breConfig: config,
    configVersion: config._version || config.version,
    reasoningTrail: appendTrail(
      state,
      packVer
        ? `Company lending rules loaded (tiered pack v${packVer}).`
        : 'Company lending rules loaded.'
    ),
    createdAt: state.createdAt || nowIso(),
    updatedAt: nowIso(),
  };
}

async function nodeFetchCibil(state) {
  let report;
  const forceCrif = Boolean(state.forceCrif);

  if (BRE_MOCK_CIBIL && state.panNumber) {
    report = fetchMockCibilReport(state.panNumber);
  } else {
    const isRepeat = await isRepeatApplication(state.applicationId);
    const loaded = await loadBestCibilReport({
      userId: state.userId,
      applicationId: state.applicationId,
      maxAgeDays: config.digitapCibilMaxAgeDays || 30,
      appScopedOnly: isRepeat,
    });

    const is101 = loaded.available && Number(loaded.raw?.provider_result_code) === 101;
    const canReuseStored101 =
      !forceCrif && is101 && (loaded.reuseKind === 'app_scoped' || loaded.reuseKind === 'fresh_user');

    // Prefer stored application / fresh user 101 — do not re-pull Digitap for every credit check
    if (canReuseStored101) {
      report = normalizeCibilFromDb(loaded);
      const when = loaded.raw?.created_at
        ? new Date(loaded.raw.created_at).toISOString().slice(0, 10)
        : null;
      console.info(
        `[credit-decision] Reusing stored CRIF score=${loaded.score ?? 'n/a'} kind=${loaded.reuseKind} app=${loaded.raw?.loan_application_id ?? 'n/a'} (no Digitap call)`
      );
      return {
        cibilReport: report,
        reasoningTrail: appendTrail(
          state,
          `${describeCibilFetch(report)} (reused stored CRIF${when ? ` from ${when}` : ''}).`
        ),
        updatedAt: nowIso(),
      };
    }

    if (state.userId) {
      console.info(
        `[credit-decision] CRIF live pull needed user=${state.userId} app=${state.applicationId || 0} force=${forceCrif} repeat=${isRepeat} loaded101=${is101} kind=${loaded.reuseKind || 'none'}`
      );
      try {
        await cibilService.fetchAndStoreReport({
          userId: state.userId,
          applicationId: state.applicationId,
          force: forceCrif || isRepeat,
          overrides: state.crifOverrides || null,
        });
        const refreshed = await loadBestCibilReport({
          userId: state.userId,
          applicationId: state.applicationId,
          appScopedOnly: isRepeat,
        });
        report = normalizeCibilFromDb(refreshed);
      } catch (err) {
        console.warn(
          '[credit-decision] Digitap CRIF fetch failed:',
          err.code || 'UNKNOWN',
          err.message || '',
          err.vendorMessage ? `vendor="${err.vendorMessage}"` : '',
          err.requestId ? `request_id=${err.requestId}` : '',
          err.status ? `http=${err.status}` : ''
        );

        const detail = err.vendorMessage
          ? `${err.message} (${err.vendorMessage})`
          : err.message;

        // Incomplete applicant profile — surface to staff so they can fill fields (do not MANUAL_REVIEW-swallow)
        if (err.code === 'DIGITAP_CRIF_VALIDATION') {
          throw err;
        }

        // Prefer stored 101 over empty NTC when live pull fails (incl. force re-fetch)
        // Reloan: never fall back to the earlier loan's report
        const stored = await loadStoredHit101({
          userId: state.userId,
          applicationId: state.applicationId,
          appScopedOnly: isRepeat,
        });
        if (stored.available && Number(stored.raw?.provider_result_code) === 101) {
          report = normalizeCibilFromDb(stored);
          const when = stored.raw?.created_at
            ? new Date(stored.raw.created_at).toISOString().slice(0, 10)
            : 'unknown date';
          return {
            cibilReport: report,
            reasoningTrail: appendTrail(
              state,
              `Live Digitap pull failed: ${detail}. Using stored CRIF from ${when} (score ${stored.score ?? 'n/a'}).`
            ),
            updatedAt: nowIso(),
          };
        }

        // No usable stored report — fail closed (do not invent bureau data)
        if (
          ['DIGITAP_CREDIT_NOT_LIVE', 'DIGITAP_CREDIT_OTP_GATE', 'DIGITAP_CREDIT_CONFIG', 'DIGITAP_CRIF_INCOMPLETE_101', 'DIGITAP_CRIF_HTTP'].includes(
            err.code
          ) ||
          config.nodeEnv === 'production'
        ) {
          return {
            cibilReport: normalizeCibilFromDb({ available: false }),
            finalVerdict: 'MANUAL_REVIEW',
            reasoningTrail: appendTrail(
              state,
              `Bureau pull blocked: ${detail}. No stored CRIF hit available. Manual review required.`
            ),
            updatedAt: nowIso(),
          };
        }

        report = normalizeCibilFromDb(
          await loadBestCibilReport({
            userId: state.userId,
            applicationId: state.applicationId,
            appScopedOnly: isRepeat,
          })
        );
      }
    } else {
      report = normalizeCibilFromDb(loaded);
    }
  }

  // Result code 103 → name not found → manual review
  if (report?.provider_result_code === 103) {
    return {
      cibilReport: report,
      finalVerdict: 'MANUAL_REVIEW',
      postEligibilityTarget: 'manual_review',
      reasoningTrail: appendTrail(
        state,
        'Digitap CRIF result 103: name not found against mobile. Manual review.'
      ),
      updatedAt: nowIso(),
    };
  }

  return {
    cibilReport: report,
    reasoningTrail: appendTrail(state, describeCibilFetch(report)),
    updatedAt: nowIso(),
  };
}

async function nodeClassifyCibil(state) {
  const useTiered = state.breConfig?.tiered_engine?.enabled !== false && state.breConfig?.rulePack;
  if (!useTiered) {
    const { classifyCibilBand, checkBureauRedFlags } = require('../utils/decisionHelpers');
    const band = classifyCibilBand(state.cibilReport, state.breConfig);
    const { hit, reason } = checkBureauRedFlags(state.cibilReport, state.breConfig);
    const engineRoute = hit ? 'hard_reject' : band === 'excellent' ? 'pre_approve' : 'request_aa';
    return {
      cibilBand: band,
      bureauRedFlagHit: hit,
      bureauRedFlagReason: hit ? reason : null,
      engineRoute,
      // Soft routes go through income_bureau_eligibility first
      postEligibilityTarget:
        engineRoute === 'hard_reject'
          ? 'hard_reject'
          : engineRoute === 'pre_approve'
            ? 'pre_approve'
            : engineRoute === 'manual_review'
              ? 'manual_review'
              : 'request_aa',
      reasoningTrail: appendTrail(state, `Legacy classify: band=${band}`),
      updatedAt: nowIso(),
    };
  }

  const engine = evaluateBureauPhase({
    cibilReport: state.cibilReport,
    breConfig: state.breConfig,
    context: engineContext(state),
  });

  const route = engine.route || 'request_aa';
  return {
    ...applyEngineState(engine),
    postEligibilityTarget:
      route === 'hard_reject'
        ? 'hard_reject'
        : route === 'pre_approve'
          ? 'pre_approve'
          : route === 'manual_review'
            ? 'manual_review'
            : 'request_aa',
    reasoningTrail: appendTrailMany(state, engine.trailMessages),
    updatedAt: nowIso(),
  };
}

async function nodeIncomeBureauEligibility(state) {
  const { assessEligibility } = require('../services/loanEligibilityEngine');
  const target = state.postEligibilityTarget || state.engineRoute || 'request_aa';

  // Hard bureau reject skips eligibility calc
  if (target === 'hard_reject' || state.bureauRedFlagHit) {
    return {
      eligibilityDecision: 'decline',
      eligibleAmount: 0,
      postEligibilityTarget: 'hard_reject',
      reasoningTrail: appendTrail(state, 'Income-Bureau eligibility skipped (bureau hard reject).'),
      updatedAt: nowIso(),
    };
  }

  try {
    const rawOverride =
      state.cibilReport?.accounts || state.cibilReport?.tradelines
        ? {
            accounts: state.cibilReport.accounts || state.cibilReport.tradelines,
          }
        : null;

    let scoreBandLimit = null;
    try {
      const band = state.cibilBand || 'medium';
      const terms = getLoanTerms(
        band === 'excellent' ? 'excellent' : 'medium',
        'clean',
        state.breConfig
      );
      if (terms?.max_amount) scoreBandLimit = Number(terms.max_amount);
    } catch {
      /* ignore */
    }

    const assessment = await assessEligibility(state.applicationId, {
      assessedBy: null,
      thresholds: {
        ...(state.breConfig?.income_bureau_eligibility || {}),
        ...(scoreBandLimit != null ? { score_band_limit: scoreBandLimit } : {}),
      },
      rawReportJsonOverride: rawOverride,
    });

    let nextTarget = target;
    const incomeUnverified =
      assessment.salary_verification_status === 'unverified' ||
      /income not verified/i.test(String(assessment.decision_reason || '')) ||
      (Array.isArray(assessment.flags) && assessment.flags.includes('income_pending_aa'));

    if (assessment.decision === 'decline') {
      // CRIF-first path should rarely decline for unverified income; keep soft routes.
      if (incomeUnverified && !state.aaReport) {
        if (target === 'pre_approve') nextTarget = 'pre_approve';
        else if (target === 'manual_review') nextTarget = 'manual_review';
        else nextTarget = 'request_aa';
      } else if (Number(assessment.final_eligible_amount || 0) <= 0 && !incomeUnverified) {
        nextTarget = 'hard_reject';
      } else if (target === 'pre_approve') {
        nextTarget = 'pre_approve';
      } else if (target === 'manual_review') {
        nextTarget = 'manual_review';
      } else {
        nextTarget = state.aaReport ? 'final' : 'request_aa';
      }
    } else if (assessment.decision === 'refer_to_credit') {
      // Soft refer — keep pre_approve on excellent CIBIL; otherwise manual
      nextTarget = target === 'pre_approve' ? 'pre_approve' : 'manual_review';
    } else if (target === 'pre_approve') {
      nextTarget = 'pre_approve';
    } else if (target === 'request_aa' || target === 'final') {
      nextTarget = state.aaReport ? 'final' : 'request_aa';
    }

    const trailNote = incomeUnverified
      ? ' Income cap pending AA; amount from CRIF + product.'
      : '';

    return {
      eligibilityAssessment: assessment,
      eligibilityDecision: assessment.decision,
      eligibleAmount: assessment.final_eligible_amount,
      postEligibilityTarget: nextTarget,
      reasoningTrail: appendTrail(
        state,
        `Income-Bureau eligibility: ${assessment.decision} — eligible ₹${Number(assessment.final_eligible_amount || 0).toLocaleString('en-IN')} (ICR ${assessment.icr_value ?? 'n/a'}, band ${assessment.icr_band ?? 'n/a'}). ${assessment.decision_reason || ''}${trailNote}`
      ),
      updatedAt: nowIso(),
    };
  } catch (err) {
    console.warn('[credit-decision] eligibility assess failed:', err.message);
    return {
      eligibilityDecision: 'refer_to_credit',
      eligibleAmount: 0,
      postEligibilityTarget: target === 'pre_approve' ? 'pre_approve' : 'manual_review',
      reasoningTrail: appendTrail(
        state,
        `Income-Bureau eligibility failed: ${err.message}. Continuing with bureau route.`
      ),
      updatedAt: nowIso(),
    };
  }
}

function resolveSuggestedAmount(state, bandTermsMax) {
  const requested = Number(state.requestedAmount) || 0;
  const productMax = Number(state.eligibilityAssessment?.product_max_limit) || null;
  const eligibilityCap =
    state.eligibleAmount != null && Number.isFinite(Number(state.eligibleAmount))
      ? Number(state.eligibleAmount)
      : null;
  const caps = [requested > 0 ? requested : Infinity];
  if (bandTermsMax > 0) caps.push(bandTermsMax);
  if (productMax > 0) caps.push(productMax);
  if (eligibilityCap != null && eligibilityCap > 0) caps.push(eligibilityCap);
  const amount = Math.min(...caps);
  return Number.isFinite(amount) && amount > 0 ? amount : 0;
}

async function nodePreApprove(state) {
  const terms = getLoanTerms('excellent', 'clean', state.breConfig);
  const maxAmount = terms.max_amount || 0;
  const approvedAmount = resolveSuggestedAmount(state, maxAmount);

  return {
    finalVerdict: 'PRE_APPROVED',
    approvedAmount,
    approvedRoi: terms.roi_annual_pct ?? null,
    approvedTenureMonths: terms.tenure_months_max ?? null,
    requiresGuarantor: false,
    reasoningTrail: appendTrail(
      state,
      `Strong credit. Suggested loan amount up to ₹${Number(approvedAmount).toLocaleString('en-IN')}.`
    ),
    updatedAt: nowIso(),
  };
}

async function nodeHardReject(state) {
  const reason =
    state.bureauRedFlagReason ||
    state.engineResult?.route_reason ||
    'credit score is too low or there is a serious bureau issue';

  // When AA bank report is already mapped, still run full-phase so Feature Risk /
  // BRE show Bank N/300 and resolve WAITING_AA — verdict stays REJECTED.
  if (hasMappedAaReport(state) && state.breConfig?.rulePack) {
    const engine = evaluateFullPhase({
      cibilReport: state.cibilReport,
      aaReport: state.aaReport,
      breConfig: state.breConfig,
      context: engineContext(state),
    });
    const cleanliness =
      state.aaCleanliness || assessAaCleanliness(state.aaReport, state.breConfig).cleanliness;
    return {
      ...applyEngineState(engine),
      finalVerdict: 'REJECTED',
      aaCleanliness: cleanliness,
      approvedAmount: 0,
      eligibleAmount: 0,
      approvedRoi: null,
      approvedTenureMonths: null,
      requiresGuarantor: false,
      reasoningTrail: appendTrailMany(
        { reasoningTrail: appendTrailMany(state, engine.trailMessages) },
        [
          `Cannot auto-approve: ${reason}`,
          'Full bank+bureau evaluation stored; hard reject still applies.',
        ]
      ),
      updatedAt: nowIso(),
    };
  }

  return {
    finalVerdict: 'REJECTED',
    approvedAmount: 0,
    eligibleAmount: 0,
    reasoningTrail: appendTrail(state, `Cannot auto-approve: ${reason}`),
    updatedAt: nowIso(),
  };
}

function hasMappedAaReport(state) {
  return Boolean(state?.aaReport && !state.aaReport.mapping_pending);
}

async function nodeManualReviewBureau(state) {
  const terms = getLoanTerms(
    state.cibilBand === 'excellent' ? 'excellent' : 'medium',
    'clean',
    state.breConfig
  );
  const suggested = resolveSuggestedAmount(state, terms.max_amount || 0);
  const staffReason =
    (state.engineResult?.route_reason ||
      'Bureau hygiene / freshness requires manager review before bank pull.') +
    (suggested > 0
      ? ` Suggested cap ₹${suggested.toLocaleString('en-IN')} (CRIF/product).`
      : '');

  // When AA is already mapped, still run full-phase so Feature Risk shows Bank N/300
  // even though the staff path remains MANUAL_REVIEW.
  if (hasMappedAaReport(state) && state.breConfig?.rulePack) {
    const engine = evaluateFullPhase({
      cibilReport: state.cibilReport,
      aaReport: state.aaReport,
      breConfig: state.breConfig,
      context: engineContext(state),
    });
    const cleanliness =
      state.aaCleanliness || assessAaCleanliness(state.aaReport, state.breConfig).cleanliness;
    return {
      ...applyEngineState(engine),
      finalVerdict: 'MANUAL_REVIEW',
      aaCleanliness: cleanliness,
      approvedAmount: suggested > 0 ? suggested : null,
      approvedRoi: null,
      approvedTenureMonths: null,
      requiresGuarantor: Boolean(engine.suggestedTerms?.requires_guarantor),
      reasoningTrail: appendTrailMany(
        { reasoningTrail: appendTrailMany(state, engine.trailMessages) },
        [staffReason, 'Full bank+bureau evaluation stored; manager review still required.']
      ),
      updatedAt: nowIso(),
    };
  }

  return {
    finalVerdict: 'MANUAL_REVIEW',
    approvedAmount: suggested > 0 ? suggested : null,
    reasoningTrail: appendTrail(state, staffReason),
    updatedAt: nowIso(),
  };
}

async function nodeInitiateAaConsent(state) {
  const timeoutMinutes = state.breConfig?.aa_rules?.consent_timeout_minutes ?? 30;
  const expiresAt = new Date(Date.now() + timeoutMinutes * 60 * 1000);
  const threadId = state.graphThreadId || `app-${state.applicationId}`;

  // Reuse active pending Digitap session to avoid parallel billable generateurl calls
  let existing = await getActivePendingSession(state.applicationId);
  if (existing?.provider_request_id && !isDigitapAaMock()) {
    existing = (await syncAaSession(existing, { force: true })).session;
    const stillOpen =
      ['pending', 'in_progress'].includes(String(existing.status || '').toLowerCase()) &&
      digitapBankDataService.deriveAaSessionReason(existing) !== 'cancelled';
    if (!stillOpen) existing = null;
  }
  if (existing?.hosted_url && existing?.provider_request_id) {
    return {
      aaRequired: true,
      aaConsentId: existing.consent_id || existing.provider_request_id,
      aaConsentStatus: 'pending',
      aaConsentExpiresAt: existing.expires_at
        ? new Date(existing.expires_at).toISOString()
        : expiresAt.toISOString(),
      hostedUrl: existing.hosted_url,
      finalVerdict: 'AWAITING_AA_CONSENT',
      reasoningTrail: appendTrail(
        state,
        'Reusing active Digitap bank-data link. Ask the customer to complete the secure hosted flow.'
      ),
      updatedAt: nowIso(),
    };
  }

  let consentId = null;
  let hostedUrl = null;
  let clientRefNum = null;

  if (isDigitapAaMock()) {
    consentId = initiateMockAaConsent(String(state.applicationId));
    hostedUrl = `https://svcdemo.digitap.work/mock-hosted/${consentId}`;
    clientRefNum = `MOCK-${state.applicationId}`;
  } else {
    const mobile = await resolveCustomerMobileForConsent(state.userId);
    if (!mobile) {
      throw new Error(
        'Customer mobile required for Digitap Bank Data consent. Add mobile on the customer profile and retry.'
      );
    }
    clientRefNum = `AA-${state.applicationId}-${Date.now()}`.slice(0, 50);
    const resp = await accountAggregatorService.createConsentRequest(
      state.userId,
      mobile,
      'Loan Application',
      { clientRefNum }
    );
    if (!resp.success) {
      throw new Error(resp.message || 'Failed to initiate Digitap Bank Data URL');
    }
    consentId = resp.data?.requestId || resp.data?.consentId;
    hostedUrl = resp.data?.hostedUrl || null;
    clientRefNum = resp.data?.clientRefNum || clientRefNum;
  }

  await createAaSession({
    loanApplicationId: state.applicationId,
    userId: state.userId,
    consentId,
    graphThreadId: threadId,
    expiresAt,
    provider: 'digitap',
    providerRequestId: consentId,
    clientRefNum,
    hostedUrl,
    reportSubtype: config.digitapBankReportSubtype,
  });

  return {
    aaRequired: true,
    aaConsentId: consentId,
    aaConsentStatus: 'pending',
    aaConsentExpiresAt: expiresAt.toISOString(),
    hostedUrl,
    finalVerdict: 'AWAITING_AA_CONSENT',
    reasoningTrail: appendTrail(
      state,
      'Bank statement needed. Open the Digitap secure bank link and ask the customer to approve Account Aggregator consent.'
    ),
    updatedAt: nowIso(),
  };
}

async function nodeCheckAaConsent(state) {
  let session = await getEffectiveAaSession(state.applicationId);
  const expiresAt = session?.expires_at ? new Date(session.expires_at) : null;
  const timedOut = expiresAt && expiresAt.getTime() < Date.now();

  let status = session?.status || state.aaConsentStatus || 'pending';
  let hostedUrl = session?.hosted_url || state.hostedUrl || null;

  if (isDigitapAaMock()) {
    status = checkMockConsentStatus(String(state.applicationId), { autoGrant: true });
    if (status === 'granted' && session) {
      await updateAaSessionStatus(session.id, 'granted');
    }
  } else if (session?.provider_request_id && ['pending', 'in_progress'].includes(status)) {
    // Check Digitap before declaring a timeout — the customer may have finished after our expiry
    const statusResp = await accountAggregatorService.getConsentStatus(session.provider_request_id);
    if (statusResp.success) {
      const mapped = digitapBankDataService.mapTxnStatusToConsent(
        statusResp.data?.txn_status || []
      );
      session = await applyMappedStatus(
        session,
        mapped,
        statusResp.data?.raw || statusResp.data || {}
      );
      status = session.status;
    }
    if (timedOut && ['pending', 'in_progress'].includes(status)) {
      status = 'timeout';
      await updateAaSessionStatus(session.id, 'timeout');
    }
  } else if (timedOut && ['pending', 'in_progress'].includes(status)) {
    status = 'timeout';
    if (session) await updateAaSessionStatus(session.id, 'timeout');
  }

  if (status === 'granted' || status === 'report_ready') {
    return {
      aaConsentStatus: 'granted',
      aaConsentId: session?.consent_id || session?.provider_request_id || state.aaConsentId,
      hostedUrl,
      providerTxnId: session?.provider_txn_id || null,
      reasoningTrail: appendTrail(state, 'Customer approved bank access (Digitap verified).'),
      updatedAt: nowIso(),
    };
  }

  if (status === 'timeout' || status === 'denied' || status === 'failed') {
    return {
      aaConsentStatus: status === 'failed' ? 'denied' : status,
      hostedUrl,
      updatedAt: nowIso(),
    };
  }

  return {
    aaConsentStatus: 'pending',
    hostedUrl,
    finalVerdict: 'AWAITING_AA_CONSENT',
    updatedAt: nowIso(),
  };
}

async function nodeFetchAaReport(state) {
  let aaReport;
  let mappingPending = false;
  let mappingReason = null;

  if (isDigitapAaMock()) {
    aaReport = fetchMockAaReport(state.panNumber);
  } else {
    let session = await getEffectiveAaSession(state.applicationId);
    let txnId = session?.provider_txn_id || state.providerTxnId || null;

    if (!txnId && session?.provider_request_id) {
      const statusResp = await accountAggregatorService.getConsentStatus(session.provider_request_id);
      const mapped = digitapBankDataService.mapTxnStatusToConsent(statusResp.data?.txn_status || []);
      txnId = mapped.txnId;
      if (txnId) {
        await updateAaSession(session.id, { provider_txn_id: txnId });
      }
    }

    if (!txnId) {
      throw new Error('Digitap Bank Data txn_id missing — cannot retrieve report');
    }

    if (session?.id && !session.raw_report_json && (Number(session.has_report_json) === 1 || String(session.status || '').toLowerCase() === 'report_ready')) {
      session = { ...session, raw_report_json: await loadAaSessionReportJson(session.id) };
    }

    // Persist raw JSON exactly once
    if (session?.raw_report_json) {
      const raw =
        typeof session.raw_report_json === 'string'
          ? JSON.parse(session.raw_report_json)
          : session.raw_report_json;
      const normalized = normalizeDigitapBankReport(raw);
      if (!normalized.ready) {
        mappingPending = true;
        mappingReason = normalized.reason;
        aaReport = {
          avg_balance: 0,
          bounce_count: 0,
          negative_balance_days: 0,
          salary_credit_consistency_pct: 0,
          flagged_categories_found: [],
          estimated_monthly_income: 0,
          mapping_pending: true,
        };
      } else {
        aaReport = normalized.aaReport;
      }
    } else {
      const fiResp = await accountAggregatorService.fetchFIData(null, txnId, {
        txnId,
        reportSubtype: session?.report_subtype || config.digitapBankReportSubtype,
      });
      if (!fiResp.success) {
        throw new Error(fiResp.message || 'Failed to retrieve Digitap Bank Data report');
      }

      await updateAaSession(session.id, {
        raw_report_json: JSON.stringify(fiResp.raw || fiResp.data),
        report_fetched_at: new Date(),
        status: 'report_ready',
        provider_txn_id: txnId,
      });

      const normalized = normalizeDigitapBankReport(fiResp.data);
      if (!normalized.ready) {
        mappingPending = true;
        mappingReason = normalized.reason;
        aaReport = {
          avg_balance: 0,
          bounce_count: 0,
          negative_balance_days: 0,
          salary_credit_consistency_pct: 0,
          flagged_categories_found: [],
          estimated_monthly_income: 0,
          mapping_pending: true,
        };
      } else {
        aaReport = normalized.aaReport;
      }
    }
  }

  if (mappingPending) {
    await persistAaBankStatement(state, aaReport, { mappingPending: true, aaConsentId: state.aaConsentId });
    return {
      aaReport,
      aaCleanliness: null,
      finalVerdict: 'MANUAL_REVIEW',
      postEligibilityTarget: 'manual_review',
      reasoningTrail: appendTrail(
        state,
        `Bank Data report retrieved and stored. Automatic underwriting blocked (${mappingReason || 'DIGITAP_BANK_REPORT_MAPPING_PENDING'}).`
      ),
      updatedAt: nowIso(),
    };
  }

  await enrichAaReportLenderAnalysis(state.userId, aaReport);
  const { cleanliness, reason } = assessAaCleanliness(aaReport, state.breConfig);
  await persistAaBankStatement(state, aaReport, { aaConsentId: state.aaConsentId });

  return {
    aaReport,
    aaCleanliness: cleanliness,
    postEligibilityTarget: 'final',
    reasoningTrail: appendTrail(
      state,
      `Bank statement fetched. Cleanliness: ${cleanliness}${reason ? ` (${reason})` : ''}.`
    ),
    updatedAt: nowIso(),
  };
}

/** Sync lender analyzer on AA type1 UI transactions (fast, in-process). */
async function enrichAaReportLenderAnalysis(userId, aaReport) {
  if (!aaReport || aaReport.lender_analysis) return aaReport;
  if (!Array.isArray(aaReport.ui?.recent_transactions) || !aaReport.ui.recent_transactions.length) {
    return aaReport;
  }
  let customerName = '';
  try {
    if (userId) {
      const profile = await db.select(TABLES.USER_PROFILES, 'full_name', 'user_id = ?', [userId]);
      customerName = profile?.full_name || '';
    }
  } catch (err) {
    console.warn('[AA] lender analysis name lookup failed:', err.message);
  }
  try {
    attachLenderAnalysisToAaReport(aaReport, customerName);
  } catch (err) {
    console.warn('[AA] lender analysis failed (non-blocking):', err.message);
  }
  return aaReport;
}

async function persistAaBankStatement(state, aaReport, extra = {}) {
  await enrichAaReportLenderAnalysis(state.userId, aaReport);

  const existing = await db.select(
    TABLES.BANK_STATEMENTS,
    'id',
    'user_id = ? AND loan_application_id = ?',
    [state.userId, state.applicationId]
  );

  const summary = aaReport.lender_analysis?.summary || null;
  const payload = {
    user_id: state.userId,
    loan_application_id: state.applicationId,
    fetch_type: 'aa_fetch',
    analysis_status: 'completed',
    avg_monthly_balance: aaReport.avg_balance,
    bounce_count: aaReport.bounce_count,
    aa_consent_id: extra.aaConsentId || state.aaConsentId || null,
    analysis_report: JSON.stringify({
      avg_balance: aaReport.avg_balance,
      bounce_count: aaReport.bounce_count,
      negative_balance_days: aaReport.negative_balance_days,
      salary_credit_consistency_pct: aaReport.salary_credit_consistency_pct,
      flagged_categories_found: aaReport.flagged_categories_found,
      estimated_monthly_income: aaReport.estimated_monthly_income,
      mapping_pending: Boolean(extra.mappingPending || aaReport.mapping_pending),
      source_shape: aaReport.source_shape || null,
      provider: 'digitap',
      ui: aaReport.ui || null,
      lender_analysis: aaReport.lender_analysis || null,
      lenders_detected: summary?.lenders_detected ?? null,
      distinct_lenders_disbursing_30d: summary?.distinct_lenders_disbursing_30d ?? null,
      distinct_lenders_disbursing_90d: summary?.distinct_lenders_disbursing_90d ?? null,
      ecs_return_charges: summary?.ecs_return_charges ?? null,
      total_disbursed: summary?.total_disbursed ?? null,
    }),
    updated_at: new Date(),
  };

  if (existing?.id) {
    await db.update(TABLES.BANK_STATEMENTS, payload, 'id = ?', [existing.id]);
  } else {
    await db.insert(TABLES.BANK_STATEMENTS, { ...payload, created_at: new Date() });
  }

  if (extra.skipStepComplete) {
    return;
  }

  try {
    await updateApplicationStep(
      state.userId,
      'bank_statement',
      STEP_STATUS.COMPLETED,
      state.applicationId
    );
  } catch (err) {
    console.error('[AA] Failed to mark bank_statement step complete:', err.message);
  }
}

async function nodeFinalDecisionWithAa(state) {
  const useTiered = state.breConfig?.tiered_engine?.enabled !== false && state.breConfig?.rulePack;

  if (!useTiered) {
    const config = state.breConfig;
    const band = state.cibilBand;
    const cleanliness = state.aaCleanliness || assessAaCleanliness(state.aaReport, config).cleanliness;
    let trail = [...(state.reasoningTrail || [])];
    if (cleanliness === 'dirty') {
      return {
        finalVerdict: 'REJECTED',
        aaCleanliness: cleanliness,
        reasoningTrail: [...trail, 'Not eligible: bank statement shows too many problems.'],
        updatedAt: nowIso(),
      };
    }
    const terms = getLoanTerms(band, cleanliness, config);
    const eligibilityCap =
      state.eligibleAmount != null && Number.isFinite(Number(state.eligibleAmount))
        ? Number(state.eligibleAmount)
        : terms.max_amount || 0;
    const approvedAmount = Math.min(
      state.requestedAmount || 0,
      terms.max_amount || 0,
      eligibilityCap > 0 ? eligibilityCap : terms.max_amount || 0
    );
    return {
      finalVerdict: band === 'low' || band === 'ntc' || band === 'unavailable' ? 'MANUAL_REVIEW' : 'APPROVED',
      aaCleanliness: cleanliness,
      approvedAmount: band === 'low' || band === 'ntc' || band === 'unavailable' ? null : approvedAmount,
      approvedRoi: terms.roi_annual_pct ?? null,
      approvedTenureMonths: terms.tenure_months_max ?? null,
      requiresGuarantor: Boolean(terms.requires_guarantor),
      reasoningTrail: trail,
      updatedAt: nowIso(),
    };
  }

  const engine = evaluateFullPhase({
    cibilReport: state.cibilReport,
    aaReport: state.aaReport,
    breConfig: state.breConfig,
    context: engineContext(state),
  });

  const terms = engine.suggestedTerms || {};
  const eligibilityCap =
    state.eligibleAmount != null && Number.isFinite(Number(state.eligibleAmount))
      ? Number(state.eligibleAmount)
      : terms.max_amount || 0;
  const approved =
    engine.finalVerdict === 'APPROVED'
      ? Math.min(
          state.requestedAmount || 0,
          terms.max_amount || 0,
          eligibilityCap > 0 ? eligibilityCap : terms.max_amount || 0
        )
      : null;

  return {
    ...applyEngineState(engine),
    finalVerdict: engine.finalVerdict,
    approvedAmount: approved,
    approvedRoi: approved != null ? terms.roi_annual_pct ?? null : null,
    approvedTenureMonths: approved != null ? terms.tenure_months_max ?? null : null,
    requiresGuarantor: Boolean(terms.requires_guarantor),
    reasoningTrail: appendTrailMany(
      { reasoningTrail: appendTrailMany(state, engine.trailMessages) },
      approved != null
        ? [`Suggested loan amount up to ₹${approved.toLocaleString('en-IN')}.`]
        : []
    ),
    updatedAt: nowIso(),
  };
}

async function nodeConsentTimeout(state) {
  return {
    finalVerdict: 'AA_CONSENT_TIMEOUT',
    reasoningTrail: appendTrail(
      state,
      'Customer did not approve bank access, or time ran out. You can call them and try again.'
    ),
    updatedAt: nowIso(),
  };
}

module.exports = {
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
  persistAaBankStatement,
};
