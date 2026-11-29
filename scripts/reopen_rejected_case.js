/**
 * Reopen a case rejected by mistake.
 *
 * Usage (from fintech-backend):
 *   node scripts/reopen_rejected_case.js
 *   node scripts/reopen_rejected_case.js CUS000053 LM000051
 *   node scripts/reopen_rejected_case.js CUS000053 LM000051 under_review
 */
require('../config/dotenvConfig');
const db = require('../config/database');

function normalizeCustomerCode(raw) {
  const v = String(raw || '').trim().toUpperCase();
  const m = v.match(/^CUS0*(\d+)$/);
  return m ? `CUS${m[1].padStart(6, '0')}` : v;
}

function normalizeLeadId(raw) {
  const v = String(raw || '').trim().toUpperCase();
  const m = v.match(/^LM0*(\d+)$/);
  return m ? `LM${m[1].padStart(6, '0')}` : v;
}

const CUSTOMER_CODE = normalizeCustomerCode(process.argv[2] || 'CUS000053');
const LEAD_ID = normalizeLeadId(process.argv[3] || 'LM000051');
const TARGET_STATUS = process.argv[4] || 'under_review';

async function main() {
  console.log(`Looking up: ${CUSTOMER_CODE} / ${LEAD_ID} -> ${TARGET_STATUS}`);
  const connection = await db.pool.getConnection();
  try {
    await connection.beginTransaction();

    const [rows] = await connection.query(
      `SELECT
         la.id,
         u.customer_code,
         la.lead_id,
         la.application_status,
         la.customer_status,
         la.internal_status,
         la.rejection_reason,
         la.rejected_at
       FROM tbl_loan_applications la
       JOIN tbl_users u ON u.id = la.user_id
       WHERE u.customer_code = ?
         AND la.lead_id = ?
       LIMIT 1
       FOR UPDATE`,
      [CUSTOMER_CODE, LEAD_ID]
    );

    if (!rows.length) {
      throw new Error(`No application found for ${CUSTOMER_CODE} / ${LEAD_ID}`);
    }

    const app = rows[0];
    console.log('Before:', app);

    if (!['rejected', 'offer_rejected'].includes(app.application_status)) {
      throw new Error(
        `Application is '${app.application_status}', not rejected. Nothing to reopen.`
      );
    }

    const [result] = await connection.query(
      `UPDATE tbl_loan_applications
       SET
         application_status = ?,
         customer_status = ?,
         internal_status = ?,
         rejection_reason = NULL,
         rejected_at = NULL,
         admin_remarks = CONCAT(
           COALESCE(admin_remarks, ''),
           ' | Reopened after mistaken rejection on ',
           NOW()
         )
       WHERE id = ?
         AND application_status IN ('rejected', 'offer_rejected')`,
      [TARGET_STATUS, TARGET_STATUS, TARGET_STATUS, app.id]
    );

    if (result.affectedRows !== 1) {
      throw new Error('Update failed — no row updated');
    }

    const [after] = await connection.query(
      `SELECT
         la.id,
         u.customer_code,
         la.lead_id,
         la.application_status,
         la.customer_status,
         la.internal_status,
         la.rejection_reason,
         la.rejected_at
       FROM tbl_loan_applications la
       JOIN tbl_users u ON u.id = la.user_id
       WHERE la.id = ?`,
      [app.id]
    );

    await connection.commit();
    console.log('After:', after[0]);
    console.log(`Done: ${CUSTOMER_CODE} / ${LEAD_ID} -> ${TARGET_STATUS}`);
  } catch (err) {
    await connection.rollback();
    console.error('Failed:', err.message);
    process.exitCode = 1;
  } finally {
    connection.release();
    await db.pool.end();
  }
}

main();
