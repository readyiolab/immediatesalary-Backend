/**
 * Reset an application's e-Mandate to test live Easebuzz eNACH.
 *
 * Usage (from Immediate Salary-Backend):
 *   node scripts/reset-mandate-for-test.js
 *   node scripts/reset-mandate-for-test.js 3
 *   node scripts/reset-mandate-for-test.js LAN000002
 *   node scripts/reset-mandate-for-test.js LM000002
 */
require('../config/dotenvConfig');
const db = require('../config/database');
const TABLES = require('../config/tables');

const targetArg = String(process.argv[2] || 'LAN000002').trim();

async function main() {
  console.log(`\n==============================================`);
  console.log(`🔄 Resetting e-Mandate for testing Easebuzz eNACH`);
  console.log(`Target: ${targetArg}`);
  console.log(`==============================================\n`);

  let app = null;

  if (/^\d+$/.test(targetArg)) {
    const [rows] = await db.pool.query(
      `SELECT id, user_id, lead_id, loan_account_number, application_status, customer_status, mandate_status 
       FROM ${TABLES.LOAN_APPLICATIONS} 
       WHERE id = ? LIMIT 1`,
      [Number(targetArg)]
    );
    app = rows?.[0];
  } else if (/^LAN/i.test(targetArg)) {
    const [rows] = await db.pool.query(
      `SELECT id, user_id, lead_id, loan_account_number, application_status, customer_status, mandate_status 
       FROM ${TABLES.LOAN_APPLICATIONS} 
       WHERE UPPER(loan_account_number) = ? OR UPPER(lead_id) = ? LIMIT 1`,
      [targetArg.toUpperCase(), targetArg.toUpperCase()]
    );
    app = rows?.[0];
  } else if (/^LM/i.test(targetArg)) {
    const [rows] = await db.pool.query(
      `SELECT id, user_id, lead_id, loan_account_number, application_status, customer_status, mandate_status 
       FROM ${TABLES.LOAN_APPLICATIONS} 
       WHERE UPPER(lead_id) = ? LIMIT 1`,
      [targetArg.toUpperCase()]
    );
    app = rows?.[0];
  } else {
    const [rows] = await db.pool.query(
      `SELECT la.id, la.user_id, la.lead_id, la.loan_account_number, la.application_status, la.customer_status, la.mandate_status 
       FROM ${TABLES.LOAN_APPLICATIONS} la
       JOIN ${TABLES.USERS} u ON u.id = la.user_id
       WHERE UPPER(u.customer_code) = ? 
       ORDER BY la.id DESC LIMIT 1`,
      [targetArg.toUpperCase()]
    );
    app = rows?.[0];
  }

  if (!app) {
    console.error(`❌ Application not found for: ${targetArg}`);
    process.exit(1);
  }

  console.log(`📋 Found Application ID: ${app.id}`);
  console.log(`   Lead ID: ${app.lead_id || 'N/A'}`);
  console.log(`   LAN: ${app.loan_account_number || 'N/A'}`);
  console.log(`   Current Application Status: ${app.application_status}`);
  console.log(`   Current Customer Status: ${app.customer_status}`);
  console.log(`   Current Mandate Status: ${app.mandate_status || 'N/A'}`);

  // Check existing mandate registrations
  const [mandates] = await db.pool.query(
    `SELECT id, nach_txn_id, access_key, status, created_at 
     FROM ${TABLES.MANDATE_REGISTRATIONS} 
     WHERE loan_application_id = ?`,
    [app.id]
  );

  console.log(`\nExisting Mandate records found: ${mandates.length}`);
  mandates.forEach((m) => {
    console.log(` - ID: ${m.id} | Txn: ${m.nach_txn_id} | Key: ${m.access_key} | Status: ${m.status}`);
  });

  // 1. Delete prior mandate registrations for this application
  await db.pool.query(
    `DELETE FROM ${TABLES.MANDATE_REGISTRATIONS} WHERE loan_application_id = ?`,
    [app.id]
  );
  console.log(`\n🗑️  Deleted previous mandate records for app ${app.id}`);

  // 2. Reset loan application status back to esign_completed & mandate_pending
  await db.pool.query(
    `UPDATE ${TABLES.LOAN_APPLICATIONS} 
     SET application_status = 'esign_completed',
         customer_status = 'esign_completed',
         mandate_status = 'pending',
         mandate_type = 'nach',
         updated_at = NOW()
     WHERE id = ?`,
    [app.id]
  );
  console.log(`✅ Updated loan application status to 'esign_completed' (mandate_status = 'pending')`);

  // 3. Clear cache
  try {
    const { clearApplicationDetailCache } = require('../modules/admin/services/applications/applicationCache');
    clearApplicationDetailCache(app.id);
    console.log(`🧹 In-memory application detail cache cleared`);
  } catch (_) {}

  try {
    const cache = require('../services/infra/cacheService');
    await cache.del(`app:detail:${app.id}`);
    await cache.del(`user:dashboard:${app.user_id}`);
    await cache.clearPattern(`user:${app.user_id}:*`);
    await cache.clearPattern('admin:applications:*');
    console.log(`🧹 Redis cache cleared for user and application`);
  } catch (_) {}

  console.log(`\n🎉 Reset complete! Application #${app.id} (${app.lead_id || app.loan_account_number}) is ready for Easebuzz eNACH test.`);
  console.log(`👉 Now open the customer dashboard and click "Set up auto-debit" / "Complete auto-debit".\n`);
  process.exit(0);
}

main().catch((err) => {
  console.error('\n❌ Error resetting mandate:', err.message);
  process.exit(1);
});
