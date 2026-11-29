const crypto = require('crypto');
const db = require('../../../config/database');
const TABLES = require('../../../config/tables');
const { buildFeatures } = require('../features/featureBuilder');
const { run } = require('../engine');
const { maskObject } = require('../engine/trace');
const { collect } = require('./dataCollector');
const { httpError } = require('./errors');
const ruleSetRepository = require('../repositories/ruleSetRepository');
const policyRepository = require('../repositories/policyRepository');
const decisionRepository = require('../repositories/decisionRepository');
const { resolveApplicationRef } = require('../../../utils/loan/resolveApplicationRef');

async function resolveLoanApplicationId(value) {
  const raw = String(value ?? '').trim();
  if (!raw) throw httpError(400, 'loan_application_id is required');
  if (/^\d+$/.test(raw)) {
    const id = Number(raw);
    if (!Number.isSafeInteger(id) || id < 1) throw httpError(400, 'loan_application_id is required');
    return id;
  }
  try {
    return await resolveApplicationRef(raw);
  } catch (error) {
    if (error.statusCode) throw error;
    throw httpError(404, 'Application not found');
  }
}

function inputHash(featureBundle, ruleSet) {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify({
      values: featureBundle.values,
      version: featureBundle.version,
      rule_set_id: ruleSet.id,
      rule_set_version: ruleSet.version,
    }))
    .digest('hex');
}

function withText(reasonCodes, catalog) {
  const map = new Map((catalog || []).map((row) => [row.code, row]));
  return (reasonCodes || []).map((row) => ({
    code: row.code,
    stage: row.stage,
    priority: row.priority,
    customer_text: map.get(row.code)?.customer_text || null,
    internal_text: map.get(row.code)?.internal_text || null,
  }));
}

function presentSummary(decision, catalog) {
  return {
    id: decision.id,
    loan_application_id: decision.loan_application_id,
    rule_set_id: decision.rule_set_id,
    rule_set_version: decision.rule_set_version,
    mode: decision.mode,
    attempt_no: decision.attempt_no,
    outcome: decision.outcome,
    score: decision.score,
    band: decision.band,
    nmi: decision.nmi,
    tenure_days: decision.tenure_days,
    sanction_limit: decision.sanction_limit,
    binding_constraint: decision.binding_constraint,
    requested_amount: decision.requested_amount,
    roi_per_day_pct: decision.roi_per_day_pct,
    processing_fee_pct: decision.processing_fee_pct,
    processing_fee_amt: decision.processing_fee_amt,
    data_status: decision.data_status,
    reason_codes: withText(decision.reason_codes, catalog),
    created_at: decision.created_at,
  };
}

async function productCodeFor(loanApplicationId) {
  const { getLoanTerms } = require('../../../config/loanTermsDefaults');
  const row = await db.query(
    `SELECT a.id
     FROM ${TABLES.LOAN_APPLICATIONS} a
     WHERE a.id = ?`,
    [loanApplicationId]
  );
  if (!row) throw httpError(404, 'Application not found');
  return getLoanTerms().scheme_code;
}

async function execute({
  collected,
  featureBundle,
  ruleSet,
  mode,
  attemptNo,
  parentDecisionId,
  adminId,
  refreshReason,
}) {
  const rules = await ruleSetRepository.listRules(ruleSet.id);
  const policyRows = await policyRepository.listPolicy(ruleSet.id);
  const ladderRows = await policyRepository.listLadder(ruleSet.id);
  const result = run({
    features: featureBundle.values,
    availability: featureBundle.availability,
    rules,
    bandCutoffs: ruleSet.band_cutoffs,
    policyRows,
    ladderRows,
  });
  const id = await decisionRepository.insert({
    loan_application_id: collected.applicationId,
    user_id: collected.userId,
    rule_set_id: ruleSet.id,
    rule_set_version: ruleSet.version,
    mode,
    attempt_no: attemptNo,
    parent_decision_id: parentDecisionId || null,
    input_hash: inputHash(featureBundle, ruleSet),
    bureau_snapshot_id: collected.crif?.snapshotId || null,
    aa_snapshot_id: collected.aa?.snapshotId || null,
    features: maskObject(featureBundle),
    score: result.score,
    band: result.band,
    nmi: result.nmi,
    salary_credit_amt: result.salary_credit_amt,
    tenure_days: result.tenure_days,
    caps: result.caps,
    sanction_limit: result.sanction_limit,
    binding_constraint: result.binding_constraint,
    requested_amount: featureBundle.availability.requested_amount === 'mapped'
      ? featureBundle.values.requested_amount
      : null,
    roi_per_day_pct: result.roi_per_day_pct,
    processing_fee_pct: result.processing_fee_pct,
    processing_fee_amt: result.processing_fee_amt,
    outcome: result.outcome,
    reason_codes: result.reason_codes,
    trace: result.trace,
    data_status: result.data_status,
    refresh_reason: refreshReason || null,
    created_by: adminId || null,
  });
  return decisionRepository.findById(id);
}

async function createDecision({ loanApplicationId, refresh = false, refreshReason = null, adminId = null }) {
  const id = await resolveLoanApplicationId(loanApplicationId);
  if (refresh && String(refreshReason || '').trim().length < 5) {
    throw httpError(400, 'refresh_reason is required when refresh is true');
  }
  const productCode = await productCodeFor(id);
  const active = await ruleSetRepository.findActive(productCode);
  if (!active) throw httpError(409, 'No active underwriting rule set for this product');

  const existing = await decisionRepository.latest(id, active.id, 'ACTIVE');
  if (existing && !refresh) {
    const catalog = await ruleSetRepository.listReasonCodes();
    return {
      decision: presentSummary(existing, catalog),
      reused: true,
      shadow_ran: false,
      shadow_count: 0,
    };
  }

  const collected = await collect(id);
  const featureBundle = buildFeatures(collected);
  const attemptNo = existing ? Number(existing.attempt_no) + 1 : 1;
  const decision = await execute({
    collected,
    featureBundle,
    ruleSet: active,
    mode: 'ACTIVE',
    attemptNo,
    parentDecisionId: null,
    adminId,
    refreshReason: refresh ? String(refreshReason).trim() : null,
  });

  const shadows = await ruleSetRepository.listShadow(productCode);
  for (const shadowSet of shadows) {
    const prior = await decisionRepository.latest(id, shadowSet.id, 'SHADOW');
    await execute({
      collected,
      featureBundle,
      ruleSet: shadowSet,
      mode: 'SHADOW',
      attemptNo: prior ? Number(prior.attempt_no) + 1 : 1,
      parentDecisionId: decision.id,
      adminId,
      refreshReason: null,
    });
  }

  const catalog = await ruleSetRepository.listReasonCodes();
  return {
    decision: presentSummary(decision, catalog),
    reused: false,
    shadow_ran: shadows.length > 0,
    shadow_count: shadows.length,
  };
}

async function getLatestDecision(loanApplicationId) {
  const id = await resolveLoanApplicationId(loanApplicationId);
  const decision = await decisionRepository.latestActive(id);
  if (!decision) return null;
  const catalog = await ruleSetRepository.listReasonCodes();
  return presentSummary(decision, catalog);
}

async function getDecision(id, { includeShadow = false } = {}) {
  const decision = await decisionRepository.findById(id);
  if (!decision) throw httpError(404, 'Decision not found');
  const catalog = await ruleSetRepository.listReasonCodes();
  const overrides = await decisionRepository.listOverrides(id);
  const latestOverride = overrides.length ? overrides[overrides.length - 1] : null;
  const body = {
    ...presentSummary(decision, catalog),
    features: decision.features,
    caps: decision.caps,
    trace: decision.trace,
    input_hash: decision.input_hash,
    bureau_snapshot_id: decision.bureau_snapshot_id,
    aa_snapshot_id: decision.aa_snapshot_id,
    overrides,
    effective_outcome: latestOverride ? latestOverride.new_outcome : decision.outcome,
    effective_limit: latestOverride && latestOverride.new_limit != null
      ? latestOverride.new_limit
      : decision.sanction_limit,
  };
  if (includeShadow && decision.mode === 'ACTIVE') {
    const children = await decisionRepository.listShadowChildren(decision.id);
    body.shadow_decisions = children.map((row) => presentSummary(row, catalog));
  }
  return body;
}

module.exports = {
  createDecision,
  getDecision,
  getLatestDecision,
  presentSummary,
  withText,
};
