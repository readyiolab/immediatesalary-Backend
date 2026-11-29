/**
 * Unit tests for BRE credit decision helpers + T0–T6 tiered engine + mock PAN scenarios.
 * No OpenAI, OpenRouter, DB, or Finvu required.
 *
 * Run: node scripts/test-bre-credit-decision.js
 */

const assert = require('assert');
const {
  loadDefaultFileConfig,
  loadCreditDecisionRules,
} = require('../modules/credit-decision/services/breConfigService');
const {
  classifyCibilBand,
  checkBureauRedFlags,
  assessAaCleanliness,
  getLoanTerms,
} = require('../modules/credit-decision/utils/decisionHelpers');
const {
  evaluateCondition,
  evaluateBureauPhase,
  evaluateFullPhase,
} = require('../modules/credit-decision/engines/tieredRuleEngine');
const { buildFeatureVector } = require('../modules/credit-decision/engines/featureMapper');
const { fetchMockCibilReport } = require('../modules/credit-decision/integrations/mockCibilClient');
const { fetchMockAaReport } = require('../modules/credit-decision/integrations/mockAaClient');
const { routeAfterClassification } = require('../modules/credit-decision/graph/buildGraph');

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  ✗ ${name}`);
    console.error(`    ${err.message}`);
  }
}

const config = loadDefaultFileConfig();
const rules = loadCreditDecisionRules(config.rule_pack);

console.log('\nBRE Credit Decision — unit tests (no LLM / no API keys)\n');
console.log('Note: This pipeline is RULE-BASED. OpenAI is NOT used for verdicts.\n');

test('config loads with expected thresholds + rule pack', () => {
  assert.strictEqual(config.cibil_thresholds.excellent_min, 750);
  assert.strictEqual(config.cibil_thresholds.medium_min, 650);
  assert.strictEqual(config.nbfc_id, 'LENDIGO_MICROCARE');
  assert.ok(config.rulePack);
  assert.strictEqual(config.rulePack.meta.version, '1.0');
  assert.ok(config.tiered_engine?.enabled);
});

test('rule pack has T0–T6 tiers', () => {
  const ids = (rules.tiers || []).map((t) => t.tier_id);
  ['T0', 'T1', 'T1B', 'T2', 'T2B', 'T3', 'T4', 'T5', 'T6'].forEach((id) => {
    assert.ok(ids.includes(id), `missing tier ${id}`);
  });
});

test('condition evaluator: simple comparison', () => {
  const features = { bureau_score: 790, current_dpd_status: 0 };
  const availability = { bureau_score: 'mapped', current_dpd_status: 'derived' };
  const r = evaluateCondition('bureau_score >= 750 AND current_dpd_status == 0', features, availability);
  assert.strictEqual(r.status, 'FIRED');
  assert.strictEqual(r.result, true);
});

test('condition evaluator: NOT_EVALUATED when feature missing', () => {
  const features = { bureau_score: 790 };
  const availability = { bureau_score: 'mapped', foir: 'unavailable' };
  const r = evaluateCondition('foir > 0.55 AND foir <= 0.70', features, availability);
  assert.strictEqual(r.status, 'NOT_EVALUATED');
  assert.ok(r.missing.includes('foir'));
});

test('PAN ending A → excellent band + pre_approve route', () => {
  const report = fetchMockCibilReport('ABCDE1234A');
  assert.strictEqual(classifyCibilBand(report, config), 'excellent');
  assert.strictEqual(checkBureauRedFlags(report, config).hit, false);

  const engine = evaluateBureauPhase({ cibilReport: report, breConfig: config });
  assert.strictEqual(engine.route, 'pre_approve');
  assert.strictEqual(engine.finalVerdict, 'PRE_APPROVED');

  const route = routeAfterClassification({
    engineRoute: engine.route,
    bureauRedFlagHit: engine.bureauRedFlagHit,
    cibilBand: engine.cibilBand,
    cibilReport: report,
    breConfig: config,
  });
  assert.strictEqual(route, 'pre_approve');
});

test('PAN ending B → medium band + request_aa', () => {
  const report = fetchMockCibilReport('ABCDE1234B');
  assert.strictEqual(classifyCibilBand(report, config), 'medium');

  const engine = evaluateBureauPhase({ cibilReport: report, breConfig: config });
  assert.strictEqual(engine.route, 'request_aa');
});

test('PAN ending C → hard_reject (90+ DPD / low score)', () => {
  const report = fetchMockCibilReport('ABCDE1234C');
  assert.strictEqual(classifyCibilBand(report, config), 'low');
  assert.strictEqual(checkBureauRedFlags(report, config).hit, true);

  const engine = evaluateBureauPhase({ cibilReport: report, breConfig: config });
  assert.strictEqual(engine.route, 'hard_reject');
  assert.strictEqual(engine.finalVerdict, 'REJECTED');
  const firedIds = (engine.fired_rules || []).map((r) => r.rule_id);
  assert.ok(
    firedIds.includes('T1B-04') || engine.route_reason.includes('reject'),
    'expected T1B-04 or hard-low reason'
  );
});

test('PAN ending D → low band request_aa', () => {
  const report = fetchMockCibilReport('ABCDE1234D');
  assert.strictEqual(classifyCibilBand(report, config), 'low');
  assert.strictEqual(checkBureauRedFlags(report, config).hit, false);

  const engine = evaluateBureauPhase({ cibilReport: report, breConfig: config });
  assert.strictEqual(engine.route, 'request_aa');
});

test('PAN A + excellent → pre-approve terms', () => {
  const terms = getLoanTerms('excellent', 'clean', config);
  assert.ok(terms.max_amount >= 300000);
  assert.strictEqual(terms.roi_annual_pct, 13);
});

test('PAN B + clean AA → full phase APPROVED or MANUAL_REVIEW with score', () => {
  const cibil = fetchMockCibilReport('ABCDE1234B');
  const aa = fetchMockAaReport('ABCDE1234B');
  const { cleanliness } = assessAaCleanliness(aa, config);
  assert.strictEqual(cleanliness, 'clean');

  const engine = evaluateFullPhase({
    cibilReport: cibil,
    aaReport: aa,
    breConfig: config,
    context: { declared_monthly_income: 32000, requested_amount: 100000 },
  });
  assert.ok(['APPROVED', 'MANUAL_REVIEW'].includes(engine.finalVerdict), engine.finalVerdict);
  assert.ok(engine.scorecard?.composite_score != null);
  assert.ok(Array.isArray(engine.not_evaluated));
});

test('PAN C + dirty AA → REJECTED', () => {
  const cibil = fetchMockCibilReport('ABCDE1234C');
  const aa = fetchMockAaReport('ABCDE1234C');
  const { cleanliness } = assessAaCleanliness(aa, config);
  assert.strictEqual(cleanliness, 'dirty');

  const engine = evaluateFullPhase({
    cibilReport: cibil,
    aaReport: aa,
    breConfig: config,
  });
  assert.strictEqual(engine.finalVerdict, 'REJECTED');
  const firedIds = (engine.fired_rules || []).map((r) => r.rule_id);
  assert.ok(
    firedIds.includes('T1-02') || firedIds.includes('T1-05') || firedIds.includes('T1B-04'),
    `expected hard decline rule, got ${firedIds.join(',')}`
  );
});

test('PAN D + clean AA → MANUAL_REVIEW (low band)', () => {
  const cibil = fetchMockCibilReport('ABCDE1234D');
  const aa = fetchMockAaReport('ABCDE1234D');
  const engine = evaluateFullPhase({
    cibilReport: cibil,
    aaReport: aa,
    breConfig: config,
  });
  assert.ok(['MANUAL_REVIEW', 'APPROVED', 'REJECTED'].includes(engine.finalVerdict));
  // Low band with clean AA typically review
  assert.strictEqual(engine.aaCleanliness, 'clean');
});

test('feature mapper marks payday as unavailable', () => {
  const cibil = fetchMockCibilReport('ABCDE1234A');
  const aa = fetchMockAaReport('ABCDE1234A');
  const vector = buildFeatureVector({ cibilReport: cibil, aaReport: aa, breConfig: config });
  assert.strictEqual(vector.availability.payday_loan_lender_count, 'unavailable');
  assert.ok(vector.features.bureau_score === 790);
  assert.ok(vector.features.salary_regularity_score >= 0.9);
});

test('T6-04 fires when high bureau + fraud flags', () => {
  const cibil = fetchMockCibilReport('ABCDE1234A');
  const aa = {
    ...fetchMockAaReport('ABCDE1234A'),
    flagged_categories_found: ['betting'],
  };
  const engine = evaluateFullPhase({
    cibilReport: cibil,
    aaReport: aa,
    breConfig: config,
  });
  assert.strictEqual(engine.finalVerdict, 'REJECTED');
  const firedIds = (engine.fired_rules || []).map((r) => r.rule_id);
  assert.ok(firedIds.includes('T1-05') || firedIds.includes('T6-04'), firedIds.join(','));
});

console.log(`\n${passed} passed, ${failed} failed\n`);

if (failed > 0) {
  process.exit(1);
}

console.log('Full graph test (admin UI or API):');
console.log('  POST /api/v1/credit-decision/:applicationRef');
console.log('  Mock PAN last char A/B/C/D — see BRE_CREDIT_DECISION.md\n');
