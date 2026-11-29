/**
 * T0–T6 tiered credit decision rule engine.
 * Priority: AUTO_DECLINE > HOLD/REFRESH/MANUAL_REVIEW > AUTO_APPROVE > scorecard fallback.
 * Missing features → NOT_EVALUATED (never treated as true).
 */

const { buildFeatureVector, isFeatureAvailable } = require('./featureMapper');
const { evaluateCriticalOverrides } = require('./criticalRiskOverrides');
const {
  classifyCibilBand,
  getLoanTerms,
  assessAaCleanliness,
} = require('../utils/decisionHelpers');
const {
  BANK_FEATURE_NAMES,
  BUREAU_FEATURE_NAMES,
  BANK_FEATURE_COUNT,
  BUREAU_FEATURE_COUNT,
  TOTAL_FEATURE_COUNT,
} = require('../features/featureSchema');

const BANK_FEATURE_SET = new Set(BANK_FEATURE_NAMES);
const BUREAU_FEATURE_SET = new Set(BUREAU_FEATURE_NAMES);
const ALL_RULE_TIERS = ['T0', 'T1', 'T1B', 'T2', 'T2B', 'T3', 'T5', 'T6'];

const ACTION_PRIORITY = {
  AUTO_DECLINE: 100,
  HOLD_FOR_MORE_DATA: 80,
  REFRESH_BUREAU_PULL: 80,
  MANUAL_REVIEW: 70,
  MANUAL_REVIEW_ALT_SCORECARD: 70,
  AUTO_APPROVE: 40,
  SCORE_BONUS: 10,
};

const VERDICT_MAP = {
  AUTO_DECLINE: 'REJECTED',
  HOLD_FOR_MORE_DATA: 'MANUAL_REVIEW',
  REFRESH_BUREAU_PULL: 'MANUAL_REVIEW',
  MANUAL_REVIEW: 'MANUAL_REVIEW',
  MANUAL_REVIEW_ALT_SCORECARD: 'MANUAL_REVIEW',
  AUTO_APPROVE: 'APPROVED',
};

const COMPARISON_RE = /^([a-zA-Z_][a-zA-Z0-9_]*)\s*(==|!=|>=|<=|>|<)\s*(-?\d+(?:\.\d+)?)$/;

function extractFeatureNames(condition) {
  if (!condition || typeof condition !== 'string') return [];
  const names = new Set();
  const re = /[a-zA-Z_][a-zA-Z0-9_]*/g;
  let m;
  while ((m = re.exec(condition)) !== null) {
    const token = m[0];
    if (token === 'AND' || token === 'OR') continue;
    names.add(token);
  }
  return [...names];
}

function evalComparison(left, op, right) {
  switch (op) {
    case '==':
      return left == right; // eslint-disable-line eqeqeq
    case '!=':
      return left != right; // eslint-disable-line eqeqeq
    case '>':
      return left > right;
    case '<':
      return left < right;
    case '>=':
      return left >= right;
    case '<=':
      return left <= right;
    default:
      return false;
  }
}

/**
 * Evaluate a simple boolean condition with AND / OR (OR binds weaker than AND).
 * Returns { result: boolean|null, status: 'FIRED'|'PASSED'|'NOT_EVALUATED'|'PARSE_ERROR', missing: string[] }
 */
function evaluateCondition(condition, features, availability) {
  if (!condition || typeof condition !== 'string') {
    return { result: null, status: 'PARSE_ERROR', missing: [] };
  }

  const featureNames = extractFeatureNames(condition);
  const missing = featureNames.filter((name) => !isFeatureAvailable(availability, name));
  if (missing.length > 0) {
    return { result: null, status: 'NOT_EVALUATED', missing };
  }

  // Split by OR first
  const orParts = condition.split(/\s+OR\s+/i);
  try {
    const orResults = orParts.map((orPart) => {
      const andParts = orPart.split(/\s+AND\s+/i);
      return andParts.every((clause) => {
        const trimmed = clause.trim();
        const match = COMPARISON_RE.exec(trimmed);
        if (!match) {
          throw new Error(`Unparseable clause: ${trimmed}`);
        }
        const [, name, op, rawRight] = match;
        const left = features[name];
        const right = Number(rawRight);
        return evalComparison(left, op, right);
      });
    });
    const result = orResults.some(Boolean);
    return { result, status: result ? 'FIRED' : 'PASSED', missing: [] };
  } catch (err) {
    return { result: null, status: 'PARSE_ERROR', missing: [], error: err.message };
  }
}

function ruleNeedsPhase(rule, phase) {
  const requires = rule.requires || [];
  if (phase === 'bureau') {
    return requires.length === 0 || requires.every((r) => r === 'bureau');
  }
  if (phase === 'full' || phase === 'checklist') {
    return true;
  }
  return true;
}

/** Whether this rule can affect the live verdict in the current phase. */
function ruleAffectsVerdict(rule, phase) {
  if (phase === 'full' || phase === 'checklist') return true;
  return ruleNeedsPhase(rule, phase);
}

function productMatches(rule, product) {
  if (!rule.product) return true;
  if (!product) return false;
  return String(rule.product).toLowerCase() === String(product).toLowerCase();
}

function getTier(rulePack, tierId) {
  return (rulePack?.tiers || []).find((t) => t.tier_id === tierId) || null;
}

function classifyMissingStatus(missing, hasBank) {
  const names = missing || [];
  if (!names.length) return 'NOT_EVALUATED';
  const allBank = names.every((n) => BANK_FEATURE_SET.has(n));
  const anyBank = names.some((n) => BANK_FEATURE_SET.has(n));
  if (!hasBank && (allBank || anyBank)) return 'WAITING_AA';
  if (names.every((n) => BUREAU_FEATURE_SET.has(n))) return 'NOT_IN_CRIF';
  if (!hasBank && anyBank) return 'WAITING_AA';
  return 'NOT_IN_CRIF';
}

function buildFeatureCoverage(vector) {
  const availability = vector.availability || {};
  let bureauMapped = 0;
  let bankMapped = 0;
  for (const name of BUREAU_FEATURE_NAMES) {
    if (isFeatureAvailable(availability, name)) bureauMapped += 1;
  }
  // Only count bank features when an AA/bank report was present
  if (vector.hasBank) {
    for (const name of BANK_FEATURE_NAMES) {
      if (isFeatureAvailable(availability, name)) bankMapped += 1;
    }
  }
  return {
    bureau_mapped: bureauMapped,
    bureau_total: BUREAU_FEATURE_COUNT,
    bank_mapped: bankMapped,
    bank_total: BANK_FEATURE_COUNT,
    total_mapped: bureauMapped + bankMapped,
    total: TOTAL_FEATURE_COUNT,
  };
}

/**
 * Walk every T0–T6 rule. Verdict-affecting rules use phase filter;
 * bank-only rules are still listed as WAITING_AA / NOT_IN_CRIF so staff see the full pack.
 */
function evaluateTierRules(tier, features, availability, { phase, product, hasBank = false } = {}) {
  const fired = [];
  const notEvaluated = [];
  const passed = [];
  const waitingAa = [];
  const notInCrif = [];
  const all = [];

  if (!tier?.rules) {
    return { fired, notEvaluated, passed, waitingAa, notInCrif, all };
  }

  for (const rule of tier.rules) {
    if (!productMatches(rule, product)) continue;

    const requires = rule.requires || [];
    const needsBank = requires.includes('bank');
    const affectsVerdict = ruleAffectsVerdict(rule, phase);

    // Bureau phase: still list bank rules as WAITING_AA without evaluating conditions
    if (phase === 'bureau' && needsBank && !hasBank) {
      const entry = {
        rule_id: rule.rule_id,
        tier_id: tier.tier_id,
        action: rule.action,
        message: rule.message,
        condition: rule.condition,
        status: 'WAITING_AA',
        missing_features: [],
        requires,
        score_bonus: rule.score_bonus || 0,
        cibil_only_fast_track: Boolean(rule.cibil_only_fast_track),
        affects_verdict: false,
      };
      waitingAa.push(entry);
      notEvaluated.push(entry);
      all.push(entry);
      continue;
    }

    if (phase && phase !== 'checklist' && !ruleNeedsPhase(rule, phase) && !needsBank) {
      // Product-overlay or other non-bureau rules still evaluated below when checklist
    }

    if (phase === 'bureau' && !affectsVerdict && !needsBank) {
      // e.g. T6 needs bureau+bank — already handled via needsBank; skip others only if not in checklist
    }

    const evalResult = evaluateCondition(rule.condition, features, availability);
    let status = evalResult.status;
    if (status === 'NOT_EVALUATED') {
      status = classifyMissingStatus(evalResult.missing, hasBank);
    }

    const entry = {
      rule_id: rule.rule_id,
      tier_id: tier.tier_id,
      action: rule.action,
      message: rule.message,
      condition: rule.condition,
      status,
      missing_features: evalResult.missing || [],
      requires,
      score_bonus: rule.score_bonus || 0,
      cibil_only_fast_track: Boolean(rule.cibil_only_fast_track),
      affects_verdict: Boolean(affectsVerdict),
    };

    all.push(entry);
    if (status === 'FIRED') {
      if (affectsVerdict) fired.push(entry);
      else {
        // Bank rule somehow fired without bank data — treat as not evaluated for verdict
        notEvaluated.push(entry);
      }
    } else if (status === 'WAITING_AA') {
      waitingAa.push(entry);
      notEvaluated.push(entry);
    } else if (status === 'NOT_IN_CRIF' || status === 'NOT_EVALUATED' || status === 'PARSE_ERROR') {
      if (status === 'NOT_IN_CRIF') notInCrif.push(entry);
      notEvaluated.push(entry);
    } else {
      passed.push(entry);
    }
  }

  return { fired, notEvaluated, passed, waitingAa, notInCrif, all };
}

function mergeTierResults(results) {
  const fired = [];
  const notEvaluated = [];
  const passed = [];
  const waitingAa = [];
  const notInCrif = [];
  const allRules = [];
  for (const r of results) {
    fired.push(...r.fired);
    notEvaluated.push(...r.notEvaluated);
    passed.push(...r.passed);
    waitingAa.push(...r.waitingAa);
    notInCrif.push(...r.notInCrif);
    allRules.push(...r.all);
  }
  return { fired, notEvaluated, passed, waitingAa, notInCrif, allRules };
}

// --- T4 scorecard scorers (only mapped features) ---

function scoreBureauBand(features) {
  const s = features.bureau_score;
  if (s == null) return { points: null, max: 15, skipped: true };
  let pts = 0;
  if (s >= 750) pts = 12;
  else if (s >= 700) pts = 9;
  else if (s >= 650) pts = 5;
  else if (s >= 600) pts = 2;
  return { points: pts, max: 15, skipped: false };
}

function scorePaymentHistory(features) {
  if (features.pct_payments_on_time == null && features.worst_dpd_last_12m == null) {
    return { points: null, max: 15, skipped: true };
  }
  let pts = 0;
  const onTime = features.pct_payments_on_time;
  if (onTime != null) {
    if (onTime >= 98) pts += 8;
    else if (onTime >= 95) pts += 6;
    else if (onTime >= 90) pts += 3;
  } else {
    pts += 4; // partial when only DPD known
  }
  const worst = features.worst_dpd_last_12m ?? 0;
  if (worst === 0) pts += 5;
  else if (worst < 30) pts += 3;
  else if (worst < 60) pts += 1;
  return { points: Math.min(15, pts), max: 15, skipped: false };
}

function scoreDerogatory(features) {
  if (features.num_defaults == null && features.has_settlement_or_writeoff_flag == null) {
    return { points: null, max: 15, skipped: true };
  }
  const bad =
    (features.num_defaults || 0) > 0 ||
    (features.has_settlement_or_writeoff_flag || 0) === 1 ||
    (features.has_active_npa_flag || 0) === 1;
  return { points: bad ? 0 : 15, max: 15, skipped: false };
}

function scoreUtilization(features) {
  const u = features.overall_credit_utilization_ratio;
  if (u == null) return { points: null, max: 10, skipped: true };
  let pts = 0;
  if (u < 0.3) pts = 10;
  else if (u < 0.5) pts = 6;
  else if (u < 0.75) pts = 3;
  return { points: pts, max: 10, skipped: false };
}

function scoreVintage(features) {
  const m = features.credit_history_length_months;
  if (m == null) return { points: null, max: 8, skipped: true };
  let pts = 0;
  if (m >= 60) pts = 5;
  else if (m >= 24) pts = 3;
  else if (m >= 12) pts = 1;
  return { points: pts, max: 8, skipped: false };
}

function scoreInquiries(features) {
  const n = features.num_inquiries_last_6m ?? features.num_inquiries_last_3m;
  if (n == null) return { points: null, max: 8, skipped: true };
  let pts = 0;
  if (n <= 2) pts = 8;
  else if (n <= 5) pts = 4;
  else if (n <= 8) pts = 1;
  return { points: pts, max: 8, skipped: false };
}

function scoreCashBalance(features) {
  if (features.avg_balance == null && features.days_negative_balance == null) {
    return { points: null, max: 18, skipped: true };
  }
  let pts = 0;
  const avg = features.avg_balance ?? 0;
  if (avg >= 20000) pts += 10;
  else if (avg >= 5000) pts += 6;
  else if (avg >= 1500) pts += 3;
  const neg = features.days_negative_balance ?? 0;
  if (neg === 0) pts += 8;
  else if (neg <= 3) pts += 3;
  return { points: Math.min(18, pts), max: 18, skipped: false };
}

function scoreSalary(features) {
  const s = features.salary_regularity_score;
  if (s == null) return { points: null, max: 12, skipped: true };
  let pts = 0;
  if (s >= 0.95) pts = 12;
  else if (s >= 0.8) pts = 9;
  else if (s >= 0.6) pts = 5;
  else pts = 2;
  return { points: pts, max: 12, skipped: false };
}

function scoreBounceOverdraft(features) {
  if (features.inward_bounce_count == null && features.days_negative_balance == null) {
    return { points: null, max: 9, skipped: true };
  }
  let pts = 9;
  pts -= Math.min(6, (features.inward_bounce_count || 0) * 2);
  pts -= Math.min(3, Math.floor((features.days_negative_balance || 0) / 2));
  return { points: Math.max(0, pts), max: 9, skipped: false };
}

function scoreFraudFlags(features) {
  if (features.fraud_high_severity_count == null) {
    return { points: null, max: 8, skipped: true };
  }
  const n = features.fraud_high_severity_count;
  if (n > 0) return { points: 0, max: 8, skipped: false };
  return { points: 8, max: 8, skipped: false };
}

function scoreCreditworthinessIndex(features) {
  const idx = features.overall_creditworthiness_index;
  if (idx == null) return { points: null, max: 10, skipped: true };
  return { points: Math.round((idx / 100) * 10), max: 10, skipped: false };
}

const SCORERS = {
  bureau_score_band: scoreBureauBand,
  payment_history: scorePaymentHistory,
  derogatory: scoreDerogatory,
  utilization: scoreUtilization,
  vintage: scoreVintage,
  inquiries: scoreInquiries,
  cash_balance: scoreCashBalance,
  salary: scoreSalary,
  bounce_overdraft: scoreBounceOverdraft,
  fraud_flags: scoreFraudFlags,
  creditworthiness_index: scoreCreditworthinessIndex,
};

function evaluateScorecard(rulePack, features, blend, { hasBank = false } = {}) {
  const t4 = getTier(rulePack, 'T4');
  const categories = t4?.scorecard_categories || [];
  const details = [];
  let earned = 0;
  let maxPossible = 0;
  let bureauEarned = 0;
  let bureauMax = 0;
  let bankEarned = 0;
  let bankMax = 0;
  const noBureauHit = Number(features.num_bureaus_pulled) === 0;

  for (const cat of categories) {
    const isBank = cat.source === 'bank_statement' || cat.source === 'bank';
    if (isBank && !hasBank) {
      details.push({
        category: cat.category,
        source: cat.source,
        max_points: cat.max_points,
        points: null,
        skipped: true,
        status: 'WAITING_AA',
        reason: 'waiting_aa',
      });
      continue;
    }
    if (!isBank && noBureauHit) {
      details.push({
        category: cat.category,
        source: cat.source,
        max_points: cat.max_points,
        points: null,
        skipped: true,
        status: 'NOT_IN_CRIF',
        reason: 'bureau_pull_failed',
      });
      continue;
    }

    const scorer = SCORERS[cat.scorer];
    if (!scorer) {
      details.push({ category: cat.category, skipped: true, reason: 'no_scorer', status: 'SKIPPED' });
      continue;
    }
    const result = scorer(features);
    details.push({
      category: cat.category,
      source: cat.source,
      max_points: cat.max_points,
      status: result.skipped ? 'NOT_IN_CRIF' : 'SCORED',
      ...result,
    });
    if (result.skipped || result.points == null) continue;
    earned += result.points;
    maxPossible += result.max;
    if (cat.source === 'bureau') {
      bureauEarned += result.points;
      bureauMax += result.max;
    } else {
      bankEarned += result.points;
      bankMax += result.max;
    }
  }

  const bankW = blend?.bank_statement_weight ?? 0.6;
  const bureauW = blend?.bureau_weight ?? 0.4;

  let composite;
  if (bureauMax > 0 && bankMax > 0) {
    const bureauNorm = (bureauEarned / bureauMax) * 100;
    const bankNorm = (bankEarned / bankMax) * 100;
    composite = Math.round(bureauNorm * bureauW + bankNorm * bankW);
  } else if (maxPossible > 0) {
    composite = Math.round((earned / maxPossible) * 100);
  } else {
    composite = null;
  }

  return {
    composite_score: composite,
    earned_points: earned,
    max_points_evaluated: maxPossible,
    bureau_score_part: bureauMax ? Math.round((bureauEarned / bureauMax) * 100) : null,
    bank_score_part: bankMax ? Math.round((bankEarned / bankMax) * 100) : null,
    categories: details,
  };
}

function pickHighestAction(firedRules) {
  let best = null;
  let bestPri = -1;
  for (const r of firedRules) {
    const pri = ACTION_PRIORITY[r.action] ?? 0;
    if (pri > bestPri) {
      bestPri = pri;
      best = r;
    }
  }
  return best;
}

function buildTrailMessages(engineResult) {
  const trail = [];
  trail.push(
    `Tiered rule engine v${engineResult.rule_pack_version || '1.0'} — phase: ${engineResult.phase}.`
  );

  const coverage = engineResult.feature_coverage;
  if (coverage) {
    trail.push(
      `Feature coverage: bureau ${coverage.bureau_mapped}/${coverage.bureau_total}, bank ${coverage.bank_mapped}/${coverage.bank_total} (total ${coverage.total_mapped}/${coverage.total}).`
    );
  }

  const allCount = (engineResult.all_rules || []).length;
  if (allCount > 0) {
    trail.push(
      `Rules checked ${allCount}: fired ${(engineResult.fired_rules || []).length}, passed ${(engineResult.passed_rules || []).length}, waiting AA ${(engineResult.waiting_aa || []).length}, missing in CRIF ${(engineResult.not_in_crif || []).length}.`
    );
  }

  for (const r of engineResult.fired_rules || []) {
    trail.push(`[${r.tier_id}/${r.rule_id}] ${r.action}: ${r.message}`);
  }

  if (engineResult.scorecard?.composite_score != null) {
    trail.push(
      `Composite scorecard: ${engineResult.scorecard.composite_score}/100 ` +
        `(bureau ${engineResult.scorecard.bureau_score_part ?? '—'}, bank ${engineResult.scorecard.bank_score_part ?? '—'}).`
    );
  }

  const neCount = (engineResult.not_evaluated || []).length;
  if (neCount > 0) {
    trail.push(
      `${neCount} rule(s) not binding yet (WAITING_AA / NOT_IN_CRIF): ` +
        engineResult.not_evaluated
          .slice(0, 8)
          .map((r) => r.rule_id)
          .join(', ') +
        (neCount > 8 ? '…' : '')
    );
  }

  if (engineResult.route_reason) {
    trail.push(engineResult.route_reason);
  }

  return trail;
}

/**
 * Apply Step-6 critical overrides.
 * In shadow mode: record but do not change verdict.
 * In enforce mode: AUTO_DECLINE / MANUAL_REVIEW bind.
 */
function applyOverridesToResult(engineResult, vector, breConfig) {
  const override = evaluateCriticalOverrides(
    vector.features,
    vector.availability,
    breConfig
  );
  const mode = vector.rolloutMode || vector.mode || 'legacy';
  const enforce = mode === 'enforce' || breConfig?.feature_vector_v2?.enforce === true;

  engineResult.override_action = override.action;
  engineResult.override_reasons = override.reasons;
  engineResult.override_fired = override.fired;
  engineResult.feature_schema_version = vector.featureSchemaVersion || null;
  engineResult.feature_availability = vector.availability;
  engineResult.mapped_feature_count = vector.mappedFeatureCount ?? null;
  engineResult.feature_vector_mode = mode;

  if (mode === 'shadow' && vector.legacyShadow) {
    engineResult.shadow_legacy_note =
      'feature_vector_v2 shadow: overrides/composites computed but live verdict uses current rules';
  }

  if (!enforce || override.action === 'PASS') {
    return engineResult;
  }

  if (override.action === 'AUTO_DECLINE') {
    engineResult.finalVerdict = 'REJECTED';
    engineResult.route = engineResult.phase === 'bureau' ? 'hard_reject' : 'final';
    engineResult.route_reason = `Critical override AUTO_DECLINE: ${override.reasons.join('; ')}`;
    engineResult.bureauRedFlagHit = engineResult.phase === 'bureau' ? true : engineResult.bureauRedFlagHit;
    engineResult.bureauRedFlagReason =
      engineResult.phase === 'bureau' ? engineResult.route_reason : engineResult.bureauRedFlagReason;
  } else if (override.action === 'MANUAL_REVIEW') {
    if (engineResult.finalVerdict !== 'REJECTED') {
      engineResult.finalVerdict = 'MANUAL_REVIEW';
      if (engineResult.phase === 'bureau') {
        engineResult.route = 'manual_review';
      }
      engineResult.route_reason = `Critical override MANUAL_REVIEW: ${override.reasons.join('; ')}`;
    }
  }

  return engineResult;
}
function evaluateBureauPhase({ cibilReport, breConfig, context = {} }) {
  const rulePack = breConfig.rulePack || breConfig.rule_pack_json;
  const vector = buildFeatureVector({ cibilReport, aaReport: null, breConfig, context });
  const band = classifyCibilBand(cibilReport, breConfig);
  const hasBank = false;
  const featureCoverage = buildFeatureCoverage(vector);

  // Walk ALL T0–T6 rules so staff see the full pack (bank → WAITING_AA)
  const tierResults = ALL_RULE_TIERS.map((tierId) => {
    const tier = getTier(rulePack, tierId);
    return evaluateTierRules(tier, vector.features, vector.availability, {
      phase: 'bureau',
      product: vector.product,
      hasBank,
    });
  });
  const merged = mergeTierResults(tierResults);
  const { fired, notEvaluated, passed, waitingAa, notInCrif, allRules } = merged;

  const t3Fast = fired.filter((r) => r.cibil_only_fast_track || r.rule_id === 'T3-CIBIL');

  const decline = fired.find((r) => r.action === 'AUTO_DECLINE');
  const holdOrRefresh = fired.find(
    (r) => r.action === 'HOLD_FOR_MORE_DATA' || r.action === 'REFRESH_BUREAU_PULL'
  );
  const manual = fired.find(
    (r) => r.action === 'MANUAL_REVIEW' || r.action === 'MANUAL_REVIEW_ALT_SCORECARD'
  );

  // Also honour legacy hard reject threshold when score is very low (even if T1B not fired)
  const score = Number(cibilReport?.score);
  const rejectBelow = breConfig?.cibil_thresholds?.reject_below ?? 600;
  const hardLow =
    band === 'low' && !Number.isNaN(score) && score < rejectBelow && !cibilReport?.is_new_to_credit;

  let route = 'request_aa';
  let finalVerdict = null;
  let routeReason = '';

  if (cibilReport?.bureau_pull_failed || band === 'unavailable') {
    route = 'manual_review';
    finalVerdict = 'MANUAL_REVIEW';
    routeReason = decline
      ? `${decline.rule_id}: ${decline.message}`
      : 'Bureau pull failed — no CRIF hit. Manual review required; do not treat as new-to-credit.';
  } else if (decline || hardLow) {
    route = 'hard_reject';
    finalVerdict = 'REJECTED';
    routeReason = decline
      ? `Hard decline: ${decline.rule_id} — ${decline.message}`
      : `Credit score ${score} is below reject threshold ${rejectBelow}.`;
  } else if (holdOrRefresh && !t3Fast.length) {
    // Bureau freshness / hygiene holds → manual without AA
    route = 'manual_review';
    finalVerdict = 'MANUAL_REVIEW';
    routeReason = `${holdOrRefresh.rule_id}: ${holdOrRefresh.message}`;
  } else if (t3Fast.length > 0 && band === 'excellent') {
    route = 'pre_approve';
    finalVerdict = 'PRE_APPROVED';
    routeReason = `CIBIL fast-track (${t3Fast[0].rule_id}). Bank statement not required.`;
  } else if (band === 'excellent' && !manual) {
    // Preserve excellent path even if T3-CIBIL features partially missing
    const minFast = breConfig?.tiered_engine?.cibil_only_fast_track_min_score ?? 750;
    if (score >= minFast) {
      route = 'pre_approve';
      finalVerdict = 'PRE_APPROVED';
      routeReason = `Strong CIBIL (${score}) — bank statement usually not needed.`;
    } else {
      route = 'request_aa';
      routeReason = 'CIBIL band needs bank statement confirmation.';
    }
  } else {
    route = 'request_aa';
    routeReason =
      band === 'ntc'
        ? 'New-to-credit — bank statement required for alternate underwriting.'
        : band === 'unavailable'
          ? 'Bureau report not received — manual review.'
        : 'CIBIL band requires bank statement (AA consent).';
    if (manual) {
      routeReason += ` Note: ${manual.rule_id} already flagged for review after AA.`;
    }
  }

  const scorecard = evaluateScorecard(rulePack, vector.features, breConfig.score_blend, {
    hasBank,
  });

  const engineResult = {
    phase: 'bureau',
    route,
    finalVerdict,
    route_reason: routeReason,
    cibilBand: band,
    fired_rules: fired,
    passed_rules: passed,
    waiting_aa: waitingAa,
    not_in_crif: notInCrif,
    not_evaluated: notEvaluated,
    all_rules: allRules,
    feature_coverage: featureCoverage,
    scorecard,
    features: vector.features,
    not_evaluated_features: vector.notEvaluatedFeatures,
    rule_pack_version: rulePack?.meta?.version,
  };

  applyOverridesToResult(engineResult, vector, breConfig);

  return {
    ...engineResult,
    trailMessages: buildTrailMessages(engineResult),
    bureauRedFlagHit: engineResult.route === 'hard_reject',
    bureauRedFlagReason: engineResult.route === 'hard_reject' ? engineResult.route_reason : null,
  };
}

/**
 * Full phase: after AA fetch.
 */
function evaluateFullPhase({
  cibilReport,
  aaReport,
  breConfig,
  context = {},
}) {
  const rulePack = breConfig.rulePack || breConfig.rule_pack_json;
  const vector = buildFeatureVector({ cibilReport, aaReport, breConfig, context });
  const band = classifyCibilBand(cibilReport, breConfig);
  const { cleanliness } = assessAaCleanliness(aaReport, breConfig);
  const hasBank = Boolean(aaReport);
  const featureCoverage = buildFeatureCoverage(vector);

  const tierResults = ALL_RULE_TIERS.map((tierId) => {
    const tier = getTier(rulePack, tierId);
    return evaluateTierRules(tier, vector.features, vector.availability, {
      phase: 'full',
      product: vector.product,
      hasBank,
    });
  });
  const merged = mergeTierResults(tierResults);
  const { fired, notEvaluated, passed, waitingAa, notInCrif, allRules } = merged;

  // Full-phase T3 (needs bank+bureau)
  const t3Approve = fired.filter(
    (r) => r.tier_id === 'T3' && r.action === 'AUTO_APPROVE'
  );

  let scoreBonus = 0;
  for (const r of fired) {
    if (r.action === 'SCORE_BONUS') scoreBonus += r.score_bonus || 0;
  }

  const scorecard = evaluateScorecard(rulePack, vector.features, breConfig.score_blend, {
    hasBank,
  });
  if (scorecard.composite_score != null && scoreBonus) {
    scorecard.composite_score = Math.min(100, scorecard.composite_score + scoreBonus);
    scorecard.score_bonus = scoreBonus;
  }

  const top = pickHighestAction(fired.filter((r) => r.action !== 'SCORE_BONUS'));
  const engineCfg = breConfig.tiered_engine || {};
  const approveMin = engineCfg.composite_approve_min ?? 70;
  const reviewMin = engineCfg.composite_review_min ?? 50;

  let finalVerdict = 'MANUAL_REVIEW';
  let routeReason = '';

  if (cibilReport?.bureau_pull_failed || band === 'unavailable') {
    finalVerdict = 'MANUAL_REVIEW';
    routeReason = top
      ? `${top.rule_id}: ${top.message}`
      : 'Bureau pull failed — no CRIF hit. Manual review required; do not treat as new-to-credit.';
  } else if (top?.action === 'AUTO_DECLINE') {
    finalVerdict = 'REJECTED';
    routeReason = `${top.rule_id}: ${top.message}`;
  } else if (
    top &&
    ['HOLD_FOR_MORE_DATA', 'REFRESH_BUREAU_PULL', 'MANUAL_REVIEW', 'MANUAL_REVIEW_ALT_SCORECARD'].includes(
      top.action
    )
  ) {
    finalVerdict = 'MANUAL_REVIEW';
    routeReason = `${top.rule_id}: ${top.message}`;
  } else if (t3Approve.length > 0) {
    finalVerdict = 'APPROVED';
    routeReason = `Fast-track approve: ${t3Approve[0].rule_id} — ${t3Approve[0].message}`;
  } else if (cleanliness === 'dirty') {
    finalVerdict = 'REJECTED';
    routeReason = 'Bank statement fails cleanliness checks (bounces / negative balance).';
  } else if (scorecard.composite_score != null) {
    if (scorecard.composite_score >= approveMin && cleanliness === 'clean' && band !== 'low') {
      finalVerdict = 'APPROVED';
      routeReason = `Composite score ${scorecard.composite_score} ≥ ${approveMin} with clean bank.`;
    } else if (scorecard.composite_score >= reviewMin || band === 'ntc' || band === 'low') {
      finalVerdict = 'MANUAL_REVIEW';
      routeReason = `Composite score ${scorecard.composite_score} — manager review (band=${band}, AA=${cleanliness}).`;
    } else {
      finalVerdict = 'REJECTED';
      routeReason = `Composite score ${scorecard.composite_score} below review floor ${reviewMin}.`;
    }
  } else if (cleanliness === 'borderline') {
    finalVerdict = 'MANUAL_REVIEW';
    routeReason = 'Bank statement borderline — manager review.';
  } else if (band === 'medium' && cleanliness === 'clean') {
    finalVerdict = 'APPROVED';
    routeReason = 'Medium CIBIL + clean bank (fallback).';
  } else {
    finalVerdict = 'MANUAL_REVIEW';
    routeReason = 'Insufficient mapped features for auto decision — manager review.';
  }

  const termsKey =
    band === 'excellent'
      ? 'excellent'
      : cleanliness === 'clean'
        ? 'medium'
        : 'borderline';
  const terms = getLoanTerms(
    band === 'excellent' ? 'excellent' : 'medium',
    cleanliness === 'dirty' ? 'borderline' : cleanliness,
    breConfig
  );

  const engineResult = {
    phase: 'full',
    route: 'final',
    finalVerdict,
    route_reason: routeReason,
    cibilBand: band,
    aaCleanliness: cleanliness,
    fired_rules: fired,
    passed_rules: passed,
    waiting_aa: waitingAa,
    not_in_crif: notInCrif,
    not_evaluated: notEvaluated,
    all_rules: allRules,
    feature_coverage: featureCoverage,
    scorecard,
    features: vector.features,
    not_evaluated_features: vector.notEvaluatedFeatures,
    rule_pack_version: rulePack?.meta?.version,
    suggestedTerms: terms,
    termsKey,
  };

  applyOverridesToResult(engineResult, vector, breConfig);

  return {
    ...engineResult,
    trailMessages: buildTrailMessages(engineResult),
  };
}

module.exports = {
  evaluateCondition,
  evaluateBureauPhase,
  evaluateFullPhase,
  evaluateScorecard,
  extractFeatureNames,
  applyOverridesToResult,
  buildFeatureCoverage,
  classifyMissingStatus,
  ACTION_PRIORITY,
  VERDICT_MAP,
};
