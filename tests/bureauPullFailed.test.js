const { normalizeCibilFromDb, isUsableBureauHit } = require('../modules/credit-decision/utils/cibilNormalizer');
const { classifyCibilBand } = require('../modules/credit-decision/utils/decisionHelpers');
const { extractBureauFeatures } = require('../modules/credit-decision/features/bureauFeatureExtractor');
const { evaluateBureauPhase } = require('../modules/credit-decision/engines/tieredRuleEngine');
const { buildStaffSummary } = require('../modules/credit-decision/utils/staffMessages');
const rulePack = require('../modules/credit-decision/config/creditDecisionRules.json');

describe('failed bureau pull is not NTC', () => {
  const empty = normalizeCibilFromDb({ available: false });
  const breConfig = {
    rulePack,
    cibil_thresholds: { new_to_credit_allowed: true, reject_below: 600 },
    score_blend: { bank_statement_weight: 0.6, bureau_weight: 0.4 },
    tiered_engine: { enabled: true },
  };

  test('normalizer marks pull failed without inventing DPD zeros or NTC', () => {
    expect(empty.bureau_pull_failed).toBe(true);
    expect(empty.is_new_to_credit).toBe(false);
    expect(empty.score).toBeNull();
    expect(empty.dpd_90_count).toBeNull();
    expect(empty.enquiries_last_90_days).toBeNull();
    expect(isUsableBureauHit(empty)).toBe(false);
  });

  test('band is unavailable not ntc', () => {
    expect(classifyCibilBand(empty, { cibil_thresholds: { new_to_credit_allowed: true } })).toBe(
      'unavailable'
    );
    expect(
      classifyCibilBand(
        { is_new_to_credit: true, score: null, provider_result_code: 102 },
        { cibil_thresholds: { new_to_credit_allowed: true } }
      )
    ).toBe('ntc');
  });

  test('extractor sets num_bureaus_pulled = 0 and does not map fake zeros', () => {
    const { features, availability } = extractBureauFeatures(empty);
    expect(features.num_bureaus_pulled).toBe(0);
    expect(availability.num_bureaus_pulled).toBe('derived');
    expect(features.worst_dpd_last_12m == null).toBe(true);
    expect(features.has_settlement_or_writeoff_flag == null).toBe(true);
    expect(features.num_inquiries_last_6m == null).toBe(true);
  });

  test('T0-04 fires and T4 composite is not 84 from zeros', () => {
    const engine = evaluateBureauPhase({ cibilReport: empty, breConfig, context: {} });
    expect(engine.cibilBand).toBe('unavailable');
    expect(engine.finalVerdict).toBe('MANUAL_REVIEW');
    const t004 = (engine.fired_rules || []).find((r) => r.rule_id === 'T0-04');
    expect(t004).toBeTruthy();
    expect(engine.scorecard.composite_score).toBeNull();
    const payment = (engine.scorecard.categories || []).find((c) => c.category === 'Payment History');
    expect(payment?.skipped).toBe(true);
  });

  test('staff copy does not say no credit history yet', () => {
    const msg = buildStaffSummary({
      finalVerdict: 'MANUAL_REVIEW',
      cibilBand: 'unavailable',
      cibilReport: empty,
      compositeScore: 84,
    });
    expect(msg.toLowerCase()).toMatch(/bureau report could not be pulled/);
    expect(msg.toLowerCase()).not.toMatch(/no credit history yet/);
  });
});
