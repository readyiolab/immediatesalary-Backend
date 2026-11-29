const { toPaise, toDecimalString } = require('./money');
const { runKnockout } = require('./stages/knockout');
const { runScorecard } = require('./stages/scorecard');
const { runRefer } = require('./stages/refer');
const { runNmi } = require('./stages/nmi');
const { runLimit, selectPolicy } = require('./stages/limit');
const { runPricing } = require('./stages/pricing');
const { decideOutcome } = require('./stages/outcome');
const { stageTrace, maskObject } = require('./trace');

function byStage(rules, stage) {
  return (rules || []).filter((rule) => rule.stage === stage && rule.is_active !== false);
}

function decimalCaps(capsPaise) {
  const out = {};
  for (const [name, paise] of Object.entries(capsPaise || {})) {
    out[name] = toDecimalString(paise);
  }
  return out;
}

/**
 * Pure decision. No database or HTTP.
 */
function run({ features, availability, rules, bandCutoffs, policyRows, ladderRows }) {
  const values = features || {};
  const known = availability || {};
  const knockout = runKnockout(byStage(rules, 'knockout'), values, known);
  const scorecard = runScorecard(byStage(rules, 'score'), values, known, bandCutoffs);
  const refer = runRefer(byStage(rules, 'refer'), values, known);

  const policy = scorecard.band ? selectPolicy(policyRows, scorecard.band, values.employment_type) : null;
  const freshness = policy || (policyRows && policyRows[0]) || null;
  const nmi = runNmi(values, known, policy);
  const limit = runLimit(values, known, policy, ladderRows, nmi.nmiPaise);
  const pricing = runPricing(policy, limit.limitPaise);

  const bureauFailed = known.bureau_failed === 'mapped' && Number(values.bureau_failed) === 1;
  const aaFailed = known.aa_failed === 'mapped' && Number(values.aa_failed) === 1;
  const bureauStale = !bureauFailed && Boolean(freshness) && (
    known.bureau_age_days !== 'mapped'
    || Number(values.bureau_age_days) > Number(freshness.bureau_max_age_days)
  );
  const aaStale = !aaFailed && Boolean(freshness) && (
    known.aa_age_days !== 'mapped'
    || Number(values.aa_age_days) > Number(freshness.aa_max_age_days)
  );
  const profileIncomplete = known.age !== 'mapped'
    || (known.checks_degraded === 'mapped' && Number(values.checks_degraded) === 1);
  const policyMissing = !scorecard.cutoffsValid || (scorecard.band && scorecard.band !== 'E' && !policy);

  const decision = decideOutcome({
    knockoutHits: knockout.hits,
    referHits: refer.hits,
    band: scorecard.band,
    limitPaise: limit.limitPaise,
    minTicketPaise: policy ? toPaise(policy.min_ticket) : null,
    requestedPaise: known.requested_amount === 'mapped' ? toPaise(values.requested_amount) : null,
    bureauFailed,
    aaFailed,
    bureauStale,
    aaStale,
    profileIncomplete,
    policyMissing: Boolean(policyMissing),
  });

  const dataStatus = bureauFailed
    ? 'bureau_unavailable'
    : bureauStale
      ? 'bureau_stale'
      : aaFailed
        ? 'aa_unavailable'
        : aaStale
          ? 'aa_stale'
          : 'ok';

  const trace = maskObject({
    stages: [
      stageTrace('knockout', { evaluated: knockout.evaluated }),
      stageTrace('score', { score: scorecard.score, band: scorecard.band, evaluated: scorecard.evaluated }),
      stageTrace('refer', { evaluated: refer.evaluated }),
      stageTrace('nmi', {
        haircut: nmi.haircut,
        nmi: toDecimalString(nmi.nmiPaise),
        tenure_days: nmi.tenureDays,
        raw_tenure_days: nmi.rawTenure,
      }),
      stageTrace('limit', {
        caps: decimalCaps(limit.capsPaise),
        sanction_limit: toDecimalString(limit.limitPaise),
        binding_constraint: limit.binding,
      }),
      stageTrace('pricing', {
        roi_per_day_pct: pricing.roiPerDayPct,
        processing_fee_pct: pricing.processingFeePct,
        processing_fee_amt: pricing.processingFeeAmt,
      }),
      stageTrace('outcome', { outcome: decision.outcome, data_status: dataStatus }),
    ],
  });

  return {
    outcome: decision.outcome,
    score: scorecard.score,
    band: scorecard.band,
    nmi: toDecimalString(nmi.nmiPaise),
    salary_credit_amt: known.salary_credit_amt === 'mapped' ? toDecimalString(toPaise(values.salary_credit_amt)) : null,
    tenure_days: nmi.tenureDays,
    caps: decimalCaps(limit.capsPaise),
    sanction_limit: toDecimalString(limit.limitPaise),
    binding_constraint: limit.binding,
    roi_per_day_pct: pricing.roiPerDayPct,
    processing_fee_pct: pricing.processingFeePct,
    processing_fee_amt: pricing.processingFeeAmt,
    reason_codes: decision.reasons.sort((a, b) => a.priority - b.priority),
    trace,
    data_status: dataStatus,
  };
}

module.exports = { run };
