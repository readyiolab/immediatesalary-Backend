const db = require('../../../config/database');
const TABLES = require('../../../config/tables');
const { parseJson, toJson } = require('./jsonValue');

function mapDecision(row) {
  if (!row) return null;
  return {
    ...row,
    features: parseJson(row.features_json, {}),
    caps: parseJson(row.caps_json, null),
    reason_codes: parseJson(row.reason_codes_json, []),
    trace: parseJson(row.trace_json, {}),
    nmi: row.nmi == null ? null : Number(row.nmi),
    salary_credit_amt: row.salary_credit_amt == null ? null : Number(row.salary_credit_amt),
    sanction_limit: row.sanction_limit == null ? null : Number(row.sanction_limit),
    requested_amount: row.requested_amount == null ? null : Number(row.requested_amount),
    roi_per_day_pct: row.roi_per_day_pct == null ? null : Number(row.roi_per_day_pct),
    processing_fee_pct: row.processing_fee_pct == null ? null : Number(row.processing_fee_pct),
    processing_fee_amt: row.processing_fee_amt == null ? null : Number(row.processing_fee_amt),
    score: row.score == null ? null : Number(row.score),
    attempt_no: Number(row.attempt_no),
  };
}

async function latest(loanApplicationId, ruleSetId, mode) {
  const row = await db.query(
    `SELECT * FROM ${TABLES.UW_DECISIONS}
     WHERE loan_application_id = ? AND rule_set_id = ? AND mode = ?
     ORDER BY attempt_no DESC LIMIT 1`,
    [loanApplicationId, ruleSetId, mode]
  );
  return mapDecision(row);
}

async function latestActive(loanApplicationId) {
  const row = await db.query(
    `SELECT * FROM ${TABLES.UW_DECISIONS}
     WHERE loan_application_id = ? AND mode = 'ACTIVE'
     ORDER BY id DESC LIMIT 1`,
    [loanApplicationId]
  );
  return mapDecision(row);
}

async function findById(id) {
  const row = await db.select(TABLES.UW_DECISIONS, '*', 'id = ?', [id]);
  return mapDecision(row);
}

async function insert(data) {
  const result = await db.insert(TABLES.UW_DECISIONS, {
    loan_application_id: data.loan_application_id,
    user_id: data.user_id || null,
    rule_set_id: data.rule_set_id,
    rule_set_version: data.rule_set_version,
    mode: data.mode,
    attempt_no: data.attempt_no,
    parent_decision_id: data.parent_decision_id || null,
    input_hash: data.input_hash,
    bureau_snapshot_id: data.bureau_snapshot_id || null,
    aa_snapshot_id: data.aa_snapshot_id || null,
    features_json: toJson(data.features),
    score: data.score,
    band: data.band,
    nmi: data.nmi,
    salary_credit_amt: data.salary_credit_amt,
    tenure_days: data.tenure_days,
    caps_json: toJson(data.caps),
    sanction_limit: data.sanction_limit,
    binding_constraint: data.binding_constraint,
    requested_amount: data.requested_amount,
    roi_per_day_pct: data.roi_per_day_pct,
    processing_fee_pct: data.processing_fee_pct,
    processing_fee_amt: data.processing_fee_amt,
    outcome: data.outcome,
    reason_codes_json: toJson(data.reason_codes),
    trace_json: toJson(data.trace),
    data_status: data.data_status || null,
    refresh_reason: data.refresh_reason || null,
    created_by: data.created_by || null,
  });
  return result.insertId;
}

async function listRecentActive(limit) {
  const rows = await db.queryAll(
    `SELECT id, loan_application_id, features_json, outcome, sanction_limit, band, score
     FROM ${TABLES.UW_DECISIONS}
     WHERE mode = 'ACTIVE'
     ORDER BY id DESC
     LIMIT ?`,
    [limit]
  );
  return (rows || []).map((row) => ({
    ...row,
    features: parseJson(row.features_json, {}),
    sanction_limit: row.sanction_limit == null ? null : Number(row.sanction_limit),
  }));
}

async function listShadowChildren(parentDecisionId) {
  const rows = await db.selectAll(
    TABLES.UW_DECISIONS,
    '*',
    'parent_decision_id = ? AND mode = ?',
    [parentDecisionId, 'SHADOW'],
    'ORDER BY id ASC'
  );
  return (rows || []).map(mapDecision);
}

async function insertOverride(data) {
  const result = await db.insert(TABLES.UW_DECISION_OVERRIDES, {
    decision_id: data.decision_id,
    overridden_by: data.overridden_by,
    previous_outcome: data.previous_outcome,
    new_outcome: data.new_outcome,
    previous_limit: data.previous_limit,
    new_limit: data.new_limit,
    reason: data.reason,
  });
  return result.insertId;
}

async function listOverrides(decisionId) {
  const rows = await db.selectAll(
    TABLES.UW_DECISION_OVERRIDES,
    '*',
    'decision_id = ?',
    [decisionId],
    'ORDER BY id ASC'
  );
  return (rows || []).map((row) => ({
    ...row,
    previous_limit: row.previous_limit == null ? null : Number(row.previous_limit),
    new_limit: row.new_limit == null ? null : Number(row.new_limit),
  }));
}

module.exports = {
  latest,
  latestActive,
  findById,
  insert,
  listRecentActive,
  listShadowChildren,
  insertOverride,
  listOverrides,
  mapDecision,
};
