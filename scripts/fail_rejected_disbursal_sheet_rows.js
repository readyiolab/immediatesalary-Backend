/**
 * Fail open disbursal-sheet rows for rejected apps (remove from Ready / Added / Sent).
 *
 * Usage (from fintech-backend):
 *   node scripts/fail_rejected_disbursal_sheet_rows.js
 *   node scripts/fail_rejected_disbursal_sheet_rows.js LM000146
 *   node scripts/fail_rejected_disbursal_sheet_rows.js LAN000024
 *   node scripts/fail_rejected_disbursal_sheet_rows.js --bulk
 */
require('../config/dotenvConfig');
const db = require('../config/database');
const TABLES = require('../config/tables');

function normalizeLeadId(raw) {
  const v = String(raw || '').trim().toUpperCase();
  const m = v.match(/^LM0*(\d+)$/);
  return m ? `LM${m[1].padStart(6, '0')}` : v;
}

async function previewAndFail({ leadOrLan, bulk }) {
  const connection = await db.pool.getConnection();
  try {
    let whereSql;
    let params = [];

    if (bulk) {
      whereSql = `
        la.application_status IN ('rejected', 'offer_rejected', 'cancelled')
        AND d.sheet_status IN ('queued', 'exported')
        AND COALESCE(d.status, '') NOT IN ('success')
      `;
    } else {
      const key = normalizeLeadId(leadOrLan);
      whereSql = `
        (la.lead_id = ? OR la.loan_account_number = ?)
        AND d.sheet_status IN ('queued', 'exported')
        AND COALESCE(d.status, '') NOT IN ('success')
      `;
      params = [key, key];
    }

    const [preview] = await connection.query(
      `SELECT d.id, d.sheet_status, d.status, la.lead_id, la.loan_account_number, la.application_status
       FROM ${TABLES.DISBURSEMENTS} d
       JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = d.loan_application_id
       WHERE ${whereSql}`,
      params
    );

    console.log('Rows to fail:', preview.length);
    console.table(preview || []);

    if (!preview.length) {
      console.log('Nothing to update.');
      return;
    }

    await connection.beginTransaction();
    const [result] = await connection.query(
      `UPDATE ${TABLES.DISBURSEMENTS} d
       INNER JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = d.loan_application_id
       SET
         d.sheet_status = 'failed',
         d.status = 'failed',
         d.failure_reason = 'Application rejected — removed from disbursal sheet',
         d.failure_code = 'APP_REJECTED'
       WHERE ${whereSql}`,
      params
    );
    await connection.commit();
    console.log('Updated rows:', result.affectedRows);
  } catch (err) {
    try {
      await connection.rollback();
    } catch (_) {
      /* ignore */
    }
    throw err;
  } finally {
    connection.release();
  }
}

async function main() {
  const arg = process.argv[2] || 'LM000146';
  const bulk = arg === '--bulk';
  await previewAndFail({
    leadOrLan: bulk ? null : arg,
    bulk,
  });
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
