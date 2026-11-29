const auditLogger = require('../../../services/audit/auditLogger');
const ruleSetRepository = require('../repositories/ruleSetRepository');
const policyRepository = require('../repositories/policyRepository');
const { assertSafe } = require('../engine/ruleEvaluator');
const { cutoffsValid } = require('../engine/stages/scorecard');
const { httpError } = require('./errors');

const STAGES = ['knockout', 'score', 'refer'];

function assertDraft(ruleSet) {
  if (!ruleSet) throw httpError(404, 'Rule set not found');
  if (ruleSet.status !== 'DRAFT') {
    throw httpError(409, 'Active and shadow rule sets are immutable. Clone a new version instead');
  }
}

function assertCutoffs(cutoffs) {
  if (!cutoffsValid(cutoffs)) {
    throw httpError(400, 'band_cutoffs must set A > B > C > D as numbers');
  }
}

async function bundle(ruleSet) {
  const [rules, policy, ladder] = await Promise.all([
    ruleSetRepository.listRules(ruleSet.id),
    policyRepository.listPolicy(ruleSet.id),
    policyRepository.listLadder(ruleSet.id),
  ]);
  return { ...ruleSet, rules, policy_matrix: policy, limit_ladder: ladder };
}

async function getRuleSet(id) {
  const ruleSet = await ruleSetRepository.findById(id);
  if (!ruleSet) throw httpError(404, 'Rule set not found');
  return bundle(ruleSet);
}

async function listRuleSets(filters) {
  return ruleSetRepository.list(filters);
}

async function createRuleSet(body, adminId) {
  assertCutoffs(body.band_cutoffs);
  const version = await ruleSetRepository.nextVersion(body.code);
  const id = await ruleSetRepository.insert({
    code: body.code,
    version,
    name: body.name,
    product_code: body.product_code || 'SALARY_ADVANCE',
    status: 'DRAFT',
    band_cutoffs: body.band_cutoffs,
    created_by: adminId,
    notes: body.notes || null,
  });
  return getRuleSet(id);
}

async function updateRuleSet(id, body) {
  const ruleSet = await ruleSetRepository.findById(id);
  assertDraft(ruleSet);
  if (body.band_cutoffs) assertCutoffs(body.band_cutoffs);
  await ruleSetRepository.updateDraft(id, body);
  return getRuleSet(id);
}

async function removeRuleSet(id) {
  const ruleSet = await ruleSetRepository.findById(id);
  assertDraft(ruleSet);
  await ruleSetRepository.deleteSet(id);
}

function validateRule(body) {
  if (!STAGES.includes(body.stage)) throw httpError(400, 'stage must be knockout, score, or refer');
  assertSafe(body.logic_json);
  if ((body.stage === 'knockout' || body.stage === 'refer') && !body.reason_code) {
    throw httpError(400, 'reason_code is required for knockout and refer rules');
  }
}

async function addRule(ruleSetId, body) {
  const ruleSet = await ruleSetRepository.findById(ruleSetId);
  assertDraft(ruleSet);
  validateRule(body);
  const id = await ruleSetRepository.insertRule({
    rule_set_id: ruleSetId,
    stage: body.stage,
    code: body.code,
    logic_json: body.logic_json,
    points: body.stage === 'score' ? Number(body.points || 0) : null,
    reason_code: body.reason_code || null,
    priority: body.priority == null ? 100 : Number(body.priority),
  });
  return ruleSetRepository.findRule(ruleSetId, id);
}

async function updateRule(ruleSetId, ruleId, body) {
  const ruleSet = await ruleSetRepository.findById(ruleSetId);
  assertDraft(ruleSet);
  const existing = await ruleSetRepository.findRule(ruleSetId, ruleId);
  if (!existing) throw httpError(404, 'Rule not found');
  const next = {
    stage: body.stage || existing.stage,
    logic_json: body.logic_json || existing.logic_json,
    reason_code: body.reason_code === undefined ? existing.reason_code : body.reason_code,
    code: body.code || existing.code,
  };
  validateRule(next);
  await ruleSetRepository.updateRule(ruleSetId, ruleId, {
    ...body,
    points: next.stage === 'score' ? Number(body.points ?? existing.points ?? 0) : null,
  });
  return ruleSetRepository.findRule(ruleSetId, ruleId);
}

async function removeRule(ruleSetId, ruleId) {
  const ruleSet = await ruleSetRepository.findById(ruleSetId);
  assertDraft(ruleSet);
  const existing = await ruleSetRepository.findRule(ruleSetId, ruleId);
  if (!existing) throw httpError(404, 'Rule not found');
  await ruleSetRepository.deleteRule(ruleSetId, ruleId);
}

async function replacePolicy(ruleSetId, rows) {
  const ruleSet = await ruleSetRepository.findById(ruleSetId);
  assertDraft(ruleSet);
  if (!Array.isArray(rows) || !rows.length) throw httpError(400, 'policy rows are required');
  const required = [
    'band', 'employment_type', 'pct_of_salary', 'max_total_obligation_pct', 'product_max',
    'product_min', 'min_ticket', 'max_ticket', 'limit_step', 'daily_interest_pct',
    'processing_fee_pct', 'aa_max_age_days', 'bureau_max_age_days', 'min_tenure_days', 'max_tenure_days',
  ];
  for (const row of rows) {
    for (const key of required) {
      if (row[key] == null || row[key] === '') throw httpError(400, `${key} is required on every policy row`);
    }
  }
  await policyRepository.replacePolicy(ruleSetId, rows);
  return policyRepository.listPolicy(ruleSetId);
}

async function replaceLadder(ruleSetId, rows) {
  const ruleSet = await ruleSetRepository.findById(ruleSetId);
  assertDraft(ruleSet);
  if (!Array.isArray(rows)) throw httpError(400, 'ladder rows are required');
  await policyRepository.replaceLadder(ruleSetId, rows);
  return policyRepository.listLadder(ruleSetId);
}

async function cloneRuleSet(id, adminId) {
  const source = await ruleSetRepository.findById(id);
  if (!source) throw httpError(404, 'Rule set not found');
  const version = await ruleSetRepository.nextVersion(source.code);
  const newId = await ruleSetRepository.insert({
    code: source.code,
    version,
    name: source.name,
    product_code: source.product_code,
    status: 'DRAFT',
    band_cutoffs: source.band_cutoffs,
    parent_id: source.id,
    created_by: adminId,
    notes: source.notes,
  });
  const rules = await ruleSetRepository.listRules(source.id);
  for (const rule of rules) {
    await ruleSetRepository.insertRule({
      rule_set_id: newId,
      stage: rule.stage,
      code: rule.code,
      logic_json: rule.logic_json,
      points: rule.points,
      reason_code: rule.reason_code,
      priority: rule.priority,
    });
  }
  const policy = await policyRepository.listPolicy(source.id);
  if (policy.length) await policyRepository.replacePolicy(newId, policy);
  const ladder = await policyRepository.listLadder(source.id);
  if (ladder.length) await policyRepository.replaceLadder(newId, ladder);
  return getRuleSet(newId);
}

async function promote(id, to, admin, ipAddress) {
  const ruleSet = await ruleSetRepository.findById(id);
  if (!ruleSet) throw httpError(404, 'Rule set not found');
  if (!admin?.id) throw httpError(400, 'Approver is required');
  if (ruleSet.created_by != null && Number(ruleSet.created_by) === Number(admin.id)) {
    throw httpError(403, 'Maker cannot approve their own rule set');
  }
  if (to === 'SHADOW') {
    if (ruleSet.status !== 'DRAFT') throw httpError(409, 'Only a draft can move to shadow');
    await ruleSetRepository.markShadow(id, admin.id);
  } else if (to === 'ACTIVE') {
    if (ruleSet.status !== 'SHADOW') throw httpError(409, 'Only a shadow set can become active');
    await ruleSetRepository.activate(id, ruleSet.product_code, admin.id);
  } else {
    throw httpError(400, 'Promotion target must be SHADOW or ACTIVE');
  }
  await auditLogger.logAction(
    admin.id,
    'uw_rule_set_promote',
    'tbl_uw_rule_sets',
    id,
    { status: ruleSet.status },
    { status: to },
    ipAddress || 'unknown'
  );
  return getRuleSet(id);
}

module.exports = {
  getRuleSet,
  listRuleSets,
  createRuleSet,
  updateRuleSet,
  removeRuleSet,
  addRule,
  updateRule,
  removeRule,
  replacePolicy,
  replaceLadder,
  cloneRuleSet,
  promote,
};
