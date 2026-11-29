/**
 * Inventory duplicate PANs and bank accounts before unique constraints.
 * Usage: node scripts/inventory_duplicate_pan_bank.js
 */
require('dotenv').config();
const db = require('../config/database');
const TABLES = require('../config/tables');
const { bankFingerprint } = require('../utils/fraud/bankFingerprint');

async function main() {
  console.log('=== Duplicate PAN inventory ===');
  const panDupes = await db.queryAll(`
    SELECT UPPER(REPLACE(pancard,' ','')) AS pan_norm, COUNT(DISTINCT user_id) AS user_count,
           GROUP_CONCAT(DISTINCT user_id ORDER BY user_id) AS user_ids
    FROM ${TABLES.USER_PROFILES}
    WHERE pancard IS NOT NULL AND pancard != ''
    GROUP BY UPPER(REPLACE(pancard,' ',''))
    HAVING user_count > 1
    ORDER BY user_count DESC
    LIMIT 100
  `);
  console.log(`Found ${panDupes.length} duplicate PAN groups (showing up to 100)`);
  for (const row of panDupes.slice(0, 20)) {
    console.log(`  PAN ${row.pan_norm}: ${row.user_count} users → ${row.user_ids}`);
  }

  console.log('\n=== Duplicate bank fingerprint inventory ===');
  const banks = await db.queryAll(`
    SELECT id, user_id, account_number, ifsc_code, account_fingerprint
    FROM ${TABLES.DISBURSAL_BANK_DETAILS}
    WHERE account_number IS NOT NULL AND account_number != ''
  `);
  const byFp = new Map();
  for (const b of banks || []) {
    const fp = b.account_fingerprint || bankFingerprint(b);
    if (!fp) continue;
    if (!byFp.has(fp)) byFp.set(fp, new Set());
    byFp.get(fp).add(b.user_id);
  }
  const bankDupes = [...byFp.entries()].filter(([, users]) => users.size > 1);
  console.log(`Found ${bankDupes.length} bank fingerprints shared across users`);
  for (const [fp, users] of bankDupes.slice(0, 20)) {
    console.log(`  fp ${fp.slice(0, 16)}…: users ${[...users].join(',')}`);
  }

  console.log('\nDone. Do not add UNIQUE constraints until these are reviewed.');
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
