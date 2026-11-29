/**
 * Digitap Bank Data retention / delete helper.
 * Calls vendor delete ONLY after local compliance approval flag is set.
 */
const db = require('../../config/database');
const TABLES = require('../../config/tables');
const digitapBankDataService = require('./digitapBankDataService');

/**
 * @param {{ sessionIds?: number[], dryRun?: boolean, complianceApproved?: boolean }} opts
 */
async function redactEligibleBankSessions(opts = {}) {
  const { sessionIds = [], dryRun = true, complianceApproved = false } = opts;
  if (!complianceApproved) {
    throw Object.assign(
      new Error('Digitap delete/redact requires explicit complianceApproved=true'),
      { code: 'DIGITAP_RETENTION_NOT_APPROVED' }
    );
  }

  let sessions = [];
  if (sessionIds.length) {
    sessions = await db.queryAll(
      `SELECT id, provider_txn_id, raw_report_json, loan_application_id
       FROM ${TABLES.AA_CONSENT_SESSIONS}
       WHERE id IN (${sessionIds.map(() => '?').join(',')})
         AND provider = 'digitap'
         AND provider_txn_id IS NOT NULL`,
      sessionIds
    );
  } else {
    sessions = await db.queryAll(
      `SELECT id, provider_txn_id, raw_report_json, loan_application_id
       FROM ${TABLES.AA_CONSENT_SESSIONS}
       WHERE provider = 'digitap'
         AND provider_txn_id IS NOT NULL
         AND raw_report_json IS NOT NULL
         AND report_fetched_at < DATE_SUB(NOW(), INTERVAL 90 DAY)
       ORDER BY id ASC
       LIMIT 100`
    );
  }

  const txnIds = sessions.map((s) => s.provider_txn_id).filter(Boolean);
  const results = { dryRun, count: sessions.length, deletedRemote: false, redactedLocal: 0 };

  if (!txnIds.length) return results;

  if (!dryRun) {
    await digitapBankDataService.deleteData(txnIds);
    results.deletedRemote = true;

    for (const session of sessions) {
      await db.update(
        TABLES.AA_CONSENT_SESSIONS,
        {
          raw_report_json: JSON.stringify({
            redacted: true,
            redacted_at: new Date().toISOString(),
            retained_txn_id: session.provider_txn_id,
            note: 'PII report body removed after Digitap delete',
          }),
        },
        'id = ?',
        [session.id]
      );
      results.redactedLocal += 1;
    }
  }

  return results;
}

module.exports = {
  redactEligibleBankSessions,
};
