const db = require('../../../config/database');
const TABLES = require('../../../config/tables');
const { parseJson, toJson } = require('./jsonValue');

function mapPolicy(row) {
  if (!row) return null;
  return {
    ...row,
    pct_of_salary: Number(row.pct_of_salary),
    max_total_obligation_pct: Number(row.max_total_obligation_pct),
    product_max: Number(row.product_max),
    product_min: Number(row.product_min),
    min_ticket: Number(row.min_ticket),
    max_ticket: Number(row.max_ticket),
    limit_step: Number(row.limit_step),
    daily_interest_pct: Number(row.daily_interest_pct),
    processing_fee_pct: Number(row.processing_fee_pct),
    balance_multiplier: row.balance_multiplier == null ? null : Number(row.balance_multiplier),
    ntc_cap: row.ntc_cap == null ? null : Number(row.ntc_cap),
    aa_max_age_days: Number(row.aa_max_age_days),
    bureau_max_age_days: Number(row.bureau_max_age_days),
    min_tenure_days: Number(row.min_tenure_days),
    max_tenure_days: Number(row.max_tenure_days),
    fee_in_burden: Number(row.fee_in_burden) === 1,
    params: parseJson(row.params, {}),
  };
}

function mapLadder(row) {
  if (!row) return null;
  return {
    ...row,
    completed_loans: Number(row.completed_loans),
    max_limit: Number(row.max_limit),
    is_open_ended: Number(row.is_open_ended) === 1,
  };
}

async function listPolicy(ruleSetId) {
  const rows = await db.selectAll(
    TABLES.UW_POLICY_MATRIX,
    '*',
    'rule_set_id = ?',
    [ruleSetId],
    'ORDER BY band ASC, employment_type ASC'
  );
  return (rows || []).map(mapPolicy);
}

async function replacePolicy(ruleSetId, rows) {
  const connection = await db.beginTransaction();
  try {
    await connection.query(`DELETE FROM ${TABLES.UW_POLICY_MATRIX} WHERE rule_set_id = ?`, [ruleSetId]);
    for (const row of rows) {
      await connection.query(
        `INSERT INTO ${TABLES.UW_POLICY_MATRIX}
          (rule_set_id, band, employment_type, pct_of_salary, max_total_obligation_pct,
           product_max, product_min, min_ticket, max_ticket, limit_step, daily_interest_pct,
           processing_fee_pct, balance_multiplier, ntc_cap, aa_max_age_days, bureau_max_age_days,
           min_tenure_days, max_tenure_days, fee_in_burden, params)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          ruleSetId,
          row.band,
          row.employment_type,
          row.pct_of_salary,
          row.max_total_obligation_pct,
          row.product_max,
          row.product_min,
          row.min_ticket,
          row.max_ticket,
          row.limit_step,
          row.daily_interest_pct,
          row.processing_fee_pct,
          row.balance_multiplier == null ? null : row.balance_multiplier,
          row.ntc_cap == null ? null : row.ntc_cap,
          row.aa_max_age_days,
          row.bureau_max_age_days,
          row.min_tenure_days,
          row.max_tenure_days,
          row.fee_in_burden ? 1 : 0,
          toJson(row.params || {}),
        ]
      );
    }
    await db.commit(connection);
  } catch (error) {
    await db.rollback(connection);
    throw error;
  }
}

async function listLadder(ruleSetId) {
  const rows = await db.selectAll(
    TABLES.UW_LIMIT_LADDER,
    '*',
    'rule_set_id = ?',
    [ruleSetId],
    'ORDER BY completed_loans ASC'
  );
  return (rows || []).map(mapLadder);
}

async function replaceLadder(ruleSetId, rows) {
  const connection = await db.beginTransaction();
  try {
    await connection.query(`DELETE FROM ${TABLES.UW_LIMIT_LADDER} WHERE rule_set_id = ?`, [ruleSetId]);
    for (const row of rows) {
      await connection.query(
        `INSERT INTO ${TABLES.UW_LIMIT_LADDER}
          (rule_set_id, completed_loans, max_limit, is_open_ended)
         VALUES (?, ?, ?, ?)`,
        [ruleSetId, row.completed_loans, row.max_limit, row.is_open_ended ? 1 : 0]
      );
    }
    await db.commit(connection);
  } catch (error) {
    await db.rollback(connection);
    throw error;
  }
}

async function findAuthority(roleCode) {
  const row = await db.select(TABLES.UW_OVERRIDE_AUTHORITY, '*', 'role_code = ?', [roleCode]);
  if (!row) return null;
  return {
    ...row,
    max_limit: Number(row.max_limit),
    allowed_outcomes: parseJson(row.allowed_outcomes, []),
    can_increase: Number(row.can_increase) === 1,
  };
}

module.exports = {
  listPolicy,
  replacePolicy,
  listLadder,
  replaceLadder,
  findAuthority,
  mapPolicy,
  mapLadder,
};
