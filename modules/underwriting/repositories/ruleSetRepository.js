const db = require('../../../config/database');
const TABLES = require('../../../config/tables');
const { parseJson, toJson } = require('./jsonValue');

function mapRuleSet(row) {
  if (!row) return null;
  return {
    ...row,
    band_cutoffs: parseJson(row.band_cutoffs, {}),
  };
}

function mapRule(row) {
  if (!row) return null;
  return {
    ...row,
    logic_json: parseJson(row.logic_json, {}),
    is_active: Number(row.is_active) === 1,
  };
}

async function findById(id) {
  const row = await db.select(TABLES.UW_RULE_SETS, '*', 'id = ?', [id]);
  return mapRuleSet(row);
}

async function findByCodeVersion(code, version) {
  const row = await db.select(
    TABLES.UW_RULE_SETS,
    '*',
    'code = ? AND version = ?',
    [code, version]
  );
  return mapRuleSet(row);
}

async function findActive(productCode) {
  const row = await db.select(
    TABLES.UW_RULE_SETS,
    '*',
    'product_code = ? AND status = ? ORDER BY version DESC LIMIT 1',
    [productCode, 'ACTIVE']
  );
  return mapRuleSet(row);
}

async function listShadow(productCode) {
  const rows = await db.selectAll(
    TABLES.UW_RULE_SETS,
    '*',
    'product_code = ? AND status = ?',
    [productCode, 'SHADOW'],
    'ORDER BY version ASC'
  );
  return (rows || []).map(mapRuleSet);
}

async function list({ productCode, status } = {}) {
  const where = [];
  const params = [];
  if (productCode) {
    where.push('product_code = ?');
    params.push(productCode);
  }
  if (status) {
    where.push('status = ?');
    params.push(status);
  }
  const rows = await db.selectAll(
    TABLES.UW_RULE_SETS,
    '*',
    where.join(' AND '),
    params,
    'ORDER BY code ASC, version DESC'
  );
  return (rows || []).map(mapRuleSet);
}

async function insert(data) {
  const result = await db.insert(TABLES.UW_RULE_SETS, {
    code: data.code,
    version: data.version,
    name: data.name,
    product_code: data.product_code,
    status: data.status || 'DRAFT',
    band_cutoffs: toJson(data.band_cutoffs),
    parent_id: data.parent_id || null,
    created_by: data.created_by || null,
    approved_by: data.approved_by || null,
    notes: data.notes || null,
  });
  return result.insertId;
}

async function updateDraft(id, fields) {
  const data = {};
  if (fields.name != null) data.name = fields.name;
  if (fields.notes != null) data.notes = fields.notes;
  if (fields.band_cutoffs != null) data.band_cutoffs = toJson(fields.band_cutoffs);
  if (fields.product_code != null) data.product_code = fields.product_code;
  if (!Object.keys(data).length) return;
  await db.update(TABLES.UW_RULE_SETS, data, 'id = ? AND status = ?', [id, 'DRAFT']);
}

async function nextVersion(code) {
  const row = await db.query(
    `SELECT COALESCE(MAX(version), 0) AS max_version FROM ${TABLES.UW_RULE_SETS} WHERE code = ?`,
    [code]
  );
  return Number(row?.max_version || 0) + 1;
}

async function listRules(ruleSetId) {
  const rows = await db.selectAll(
    TABLES.UW_RULES,
    '*',
    'rule_set_id = ? AND is_active = 1',
    [ruleSetId],
    'ORDER BY stage ASC, priority ASC, id ASC'
  );
  return (rows || []).map(mapRule);
}

async function findRule(ruleSetId, ruleId) {
  const row = await db.select(
    TABLES.UW_RULES,
    '*',
    'id = ? AND rule_set_id = ?',
    [ruleId, ruleSetId]
  );
  return mapRule(row);
}

async function insertRule(data) {
  const result = await db.insert(TABLES.UW_RULES, {
    rule_set_id: data.rule_set_id,
    stage: data.stage,
    code: data.code,
    logic_json: toJson(data.logic_json),
    points: data.points == null ? null : data.points,
    reason_code: data.reason_code || null,
    priority: data.priority == null ? 100 : data.priority,
    is_active: 1,
  });
  return result.insertId;
}

async function updateRule(ruleSetId, ruleId, fields) {
  const data = {};
  if (fields.stage != null) data.stage = fields.stage;
  if (fields.code != null) data.code = fields.code;
  if (fields.logic_json != null) data.logic_json = toJson(fields.logic_json);
  if (Object.prototype.hasOwnProperty.call(fields, 'points')) data.points = fields.points;
  if (Object.prototype.hasOwnProperty.call(fields, 'reason_code')) data.reason_code = fields.reason_code;
  if (fields.priority != null) data.priority = fields.priority;
  if (!Object.keys(data).length) return;
  await db.update(TABLES.UW_RULES, data, 'id = ? AND rule_set_id = ?', [ruleId, ruleSetId]);
}

async function deleteRule(ruleSetId, ruleId) {
  return db.delete(TABLES.UW_RULES, 'id = ? AND rule_set_id = ?', [ruleId, ruleSetId]);
}

async function deleteSet(id) {
  return db.delete(TABLES.UW_RULE_SETS, 'id = ? AND status = ?', [id, 'DRAFT']);
}

/**
 * Retire the current ACTIVE set for the product and mark this set ACTIVE.
 * Caller must already have checked maker-checker and status.
 */
async function activate(ruleSetId, productCode, approvedBy) {
  const connection = await db.beginTransaction();
  try {
    await connection.query(
      `UPDATE ${TABLES.UW_RULE_SETS}
       SET status = 'RETIRED', updated_at = CURRENT_TIMESTAMP
       WHERE product_code = ? AND status = 'ACTIVE' AND id <> ?`,
      [productCode, ruleSetId]
    );
    const [updated] = await connection.query(
      `UPDATE ${TABLES.UW_RULE_SETS}
       SET status = 'ACTIVE', approved_by = ?, promoted_at = NOW()
       WHERE id = ? AND status = 'SHADOW'`,
      [approvedBy, ruleSetId]
    );
    if (!updated.affectedRows) {
      throw Object.assign(new Error('Only a shadow set can become active'), { statusCode: 409 });
    }
    await db.commit(connection);
  } catch (error) {
    await db.rollback(connection);
    throw error;
  }
}

async function markShadow(ruleSetId, approvedBy) {
  await db.update(
    TABLES.UW_RULE_SETS,
    { status: 'SHADOW', approved_by: approvedBy, promoted_at: new Date() },
    'id = ? AND status = ?',
    [ruleSetId, 'DRAFT']
  );
}

async function listReasonCodes() {
  return db.selectAll(TABLES.UW_REASON_CODES, '*', '', [], 'ORDER BY sort_weight ASC, code ASC');
}

async function findReasonCodes(codes) {
  if (!codes.length) return [];
  const placeholders = codes.map(() => '?').join(',');
  return db.queryAll(
    `SELECT * FROM ${TABLES.UW_REASON_CODES} WHERE code IN (${placeholders})`,
    codes
  );
}

module.exports = {
  findById,
  findByCodeVersion,
  findActive,
  listShadow,
  list,
  insert,
  updateDraft,
  nextVersion,
  listRules,
  findRule,
  insertRule,
  updateRule,
  deleteRule,
  deleteSet,
  activate,
  markShadow,
  listReasonCodes,
  findReasonCodes,
  mapRuleSet,
  mapRule,
};
