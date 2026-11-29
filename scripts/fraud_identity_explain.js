/**
 * EXPLAIN helper for batch identity peer SQL.
 * Usage: node scripts/fraud_identity_explain.js
 * Requires DB connectivity. Prints plan; exits 1 if type=ALL on observations.
 */
require('dotenv').config();
const db = require('../config/database');
const TABLES = require('../config/tables');
const { buildBatchPeerSql } = require('../services/fraud/identityObservationService');

async function main() {
  const pairCount = 3;
  const { sql } = buildBatchPeerSql(pairCount);
  const params = ['pan', 'a'.repeat(64), 'mobile', 'b'.repeat(64), 'bank', 'c'.repeat(64), 0, 50];
  const explainSql = `EXPLAIN ${sql}`;

  console.log('--- Batch peer SQL ---');
  console.log(sql);
  console.log('--- EXPLAIN ---');

  try {
    const rows = await db.queryAll(explainSql, params);
    console.table(rows || []);

    const bad = (rows || []).filter((r) => {
      const table = String(r.table || r.TABLE || '');
      const type = String(r.type || r.TYPE || '').toLowerCase();
      return table.includes('identity_observations') && type === 'all';
    });

    if (bad.length) {
      console.error('FAIL: full table scan on identity_observations');
      process.exitCode = 1;
    } else {
      console.log('OK: no ALL scan on identity_observations (or table empty/missing)');
    }

    const covering = await db.queryAll(
      `EXPLAIN SELECT o.user_id, o.loan_application_id, o.id_type, o.fingerprint
       FROM ${TABLES.IDENTITY_OBSERVATIONS} o
       WHERE o.id_type = ? AND o.fingerprint = ? AND o.user_id != ?
       LIMIT 25`,
      ['pan', 'a'.repeat(64), 0]
    ).catch(() => []);
    console.log('--- Single-fingerprint EXPLAIN ---');
    console.table(covering || []);
  } catch (err) {
    console.error('EXPLAIN failed (migration may be pending):', err.message);
    process.exitCode = 1;
  } finally {
    await db.close().catch(() => {});
  }
}

main();
