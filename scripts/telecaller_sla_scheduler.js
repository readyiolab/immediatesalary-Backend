/**
 * Telecaller inactivity SLA: unassign stale leads and redistribute by current workload.
 * PM2 cron every 15 minutes.
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

async function run() {
  const start = Date.now();
  console.log(`[TelecallerSLA] start ${new Date().toISOString()}`);
  try {
    const assignmentService = require('../modules/admin/services/applications/assignmentService');
    const result = await assignmentService.reassignStagnantApplications();
    console.log('[TelecallerSLA] done', result, `${Date.now() - start}ms`);
  } catch (err) {
    console.error('[TelecallerSLA] failed:', err.message);
    process.exitCode = 1;
  } finally {
    setTimeout(() => process.exit(process.exitCode || 0), 500);
  }
}

run();
