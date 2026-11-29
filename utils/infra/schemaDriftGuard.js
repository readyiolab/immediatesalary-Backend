/**
 * Boot-time schema drift guard for Digitap + credit-decision migrations.
 * Fail soft (warn) by default; set SCHEMA_DRIFT_FAIL_HARD=true to abort listen.
 */

const db = require('../../config/database');
const TABLES = require('../../config/tables');

const REQUIRED_CHECKS = [
  {
    id: '074_bre_credit_runs',
    description: 'tbl_bre_credit_runs',
    sql: `SHOW TABLES LIKE '${TABLES.BRE_CREDIT_RUNS}'`,
    ok: (rows) => Array.isArray(rows) && rows.length > 0,
    fix: 'Run migration 074_bre_credit_runs.sql (npm run migrate)',
  },
  {
    id: '082_loan_eligibility',
    description: 'tbl_loan_eligibility_assessment',
    sql: `SHOW TABLES LIKE '${TABLES.LOAN_ELIGIBILITY_ASSESSMENT}'`,
    ok: (rows) => Array.isArray(rows) && rows.length > 0,
    fix: 'Run migration 082_loan_eligibility_engine.sql (npm run migrate)',
  },
  {
    id: '086_digitap_cibil_loan_application_id',
    description: 'tbl_cibil_reports.loan_application_id',
    sql: `SHOW COLUMNS FROM ${TABLES.CIBIL_REPORTS} LIKE 'loan_application_id'`,
    ok: (rows) => Array.isArray(rows) && rows.length > 0,
    fix: 'Run migration 086_digitap_integrations.sql (npm run migrate) — fixes Unknown column loan_application_id',
  },
  {
    id: '086_digitap_cibil_provider',
    description: 'tbl_cibil_reports.provider',
    sql: `SHOW COLUMNS FROM ${TABLES.CIBIL_REPORTS} LIKE 'provider'`,
    ok: (rows) => Array.isArray(rows) && rows.length > 0,
    fix: 'Run migration 086_digitap_integrations.sql (npm run migrate)',
  },
  {
    id: '086_digitap_webhook_events',
    description: 'tbl_digitap_webhook_events',
    sql: `SHOW TABLES LIKE '${TABLES.DIGITAP_WEBHOOK_EVENTS}'`,
    ok: (rows) => Array.isArray(rows) && rows.length > 0,
    fix: 'Run migration 086_digitap_integrations.sql (npm run migrate)',
  },
  {
    id: '087_features_snapshot',
    description: 'tbl_bre_credit_runs.features_snapshot',
    sql: `SHOW COLUMNS FROM ${TABLES.BRE_CREDIT_RUNS} LIKE 'features_snapshot'`,
    ok: (rows) => Array.isArray(rows) && rows.length > 0,
    fix: 'Run migration 087_credit_feature_vectors.sql (npm run migrate)',
  },
];

/**
 * @returns {Promise<{ ok: boolean, failures: Array<{id:string,fix:string,description:string}> }>}
 */
async function checkSchemaDrift() {
  const failures = [];
  for (const check of REQUIRED_CHECKS) {
    try {
      const rows = await db.queryAll(check.sql);
      if (!check.ok(rows || [])) {
        if (check.optionalUntilApplied) {
          // 087 may not exist yet during phased rollout — warn only
          console.warn(
            `⚠️  Schema drift (optional): missing ${check.description}. ${check.fix}`
          );
          continue;
        }
        failures.push({
          id: check.id,
          description: check.description,
          fix: check.fix,
        });
      }
    } catch (err) {
      if (check.optionalUntilApplied) {
        console.warn(
          `⚠️  Schema drift (optional): could not check ${check.description}: ${err.message}. ${check.fix}`
        );
        continue;
      }
      failures.push({
        id: check.id,
        description: check.description,
        fix: `${check.fix} (check error: ${err.message})`,
      });
    }
  }
  return { ok: failures.length === 0, failures };
}

/**
 * Call from index.js listen callback.
 */
async function assertSchemaOrWarn() {
  const result = await checkSchemaDrift();
  if (result.ok) {
    console.log('✅ Schema drift check passed (Digitap + eligibility + credit runs)');
    return result;
  }

  for (const f of result.failures) {
    console.error(`❌ Schema drift: missing ${f.description}. ${f.fix}`);
  }

  if (process.env.SCHEMA_DRIFT_FAIL_HARD === 'true') {
    throw new Error(
      `Schema drift detected (${result.failures.map((f) => f.id).join(', ')}). Run npm run migrate.`
    );
  }

  console.warn(
    '⚠️  Continuing despite schema drift. Set SCHEMA_DRIFT_FAIL_HARD=true to fail closed.'
  );
  return result;
}

module.exports = {
  checkSchemaDrift,
  assertSchemaOrWarn,
  REQUIRED_CHECKS,
};
