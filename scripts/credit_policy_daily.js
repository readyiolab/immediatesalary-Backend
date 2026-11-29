/**
 * Daily credit policy job — auto-restore expired cool-offs + notify customers
 * Cron: 0 8 * * * node scripts/credit_policy_daily.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const creditPolicyService = require('../modules/loan/services/credit-policy/creditPolicyService');

async function main() {
  console.log('[CreditPolicy] Daily job starting…');
  const result = await creditPolicyService.processDailyCoolOffJobs();
  console.log('[CreditPolicy] Done:', result);
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
