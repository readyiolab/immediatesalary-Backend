const db = require('../../config/database');
const TABLES = require('../../config/tables');

/**
 * True when the customer had an earlier disbursed/closed loan before this application
 * (same rule as repeatCustomerExists in modules/admin/services/shared/loanShared.js).
 * Reloans must not reuse the bureau report pulled for that earlier loan.
 */
async function isRepeatApplication(applicationId) {
  const id = Number(applicationId);
  if (!Number.isFinite(id) || id <= 0) return false;
  try {
    const row = await db.query(
      `SELECT 1 AS is_repeat
       FROM ${TABLES.LOAN_APPLICATIONS} la
       WHERE la.id = ?
         AND EXISTS (
           SELECT 1 FROM ${TABLES.LOAN_APPLICATIONS} prior
           WHERE prior.user_id = la.user_id
             AND prior.application_status IN ('disbursed', 'closed')
             AND prior.created_at < la.created_at
         )
       LIMIT 1`,
      [id]
    );
    return Boolean(row?.is_repeat);
  } catch (err) {
    console.warn('[credit] isRepeatApplication failed:', err.message);
    return false;
  }
}

module.exports = { isRepeatApplication };
