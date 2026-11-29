/**
 * Fix Payments Ledger Check errors from the Nov-2026 ledger review:
 *  1) IR000019 Madhusudan — duplicate UTR 6330 4949 68 (keep earliest, reverse rest)
 *  2) IR000042 Zameer — no-op (Account 360: ₹319 is Closed Without Full Penalty cash)
 *
 * Usage (from Software Backend):
 *   node scripts/fix_payments_ledger_check_errors.js --dry-run
 *   node scripts/fix_payments_ledger_check_errors.js
 *   node scripts/fix_payments_ledger_check_errors.js --seed-local   # insert fixture loans if missing
 *
 * Apply migration 194 first so punch status can be 'reversed'.
 */
require('../config/dotenvConfig');
const crypto = require('crypto');
const db = require('../config/database');
const TABLES = require('../config/tables');
const {
  applyPaymentsLedgerCheckFixes,
  findLoanByAccount,
} = require('../modules/mis/services/paymentsLedgerCorrectionService');

function hasFlag(name) {
  return process.argv.includes(name);
}

async function ensureReversedStatusEnum() {
  const col = await db.query(
    `SELECT COLUMN_TYPE AS columnType
     FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = 'tbl_collection_punches'
       AND COLUMN_NAME = 'status'`
  );
  const type = String(col?.columnType || '');
  if (type && !type.includes('reversed')) {
    await db.query(
      `ALTER TABLE \`tbl_collection_punches\`
       MODIFY COLUMN \`status\`
       ENUM('draft','pending_approval','approved','rejected','reversed')
       NOT NULL DEFAULT 'pending_approval'`
    );
    console.log('Applied punch status enum +reversed');
  }
}

async function seedLocalFixturesIfNeeded() {
  const existing19 = await findLoanByAccount('IR000019');
  const existing42 = await findLoanByAccount('IR000042');
  if (existing19 && existing42) {
    console.log('Fixture loans already present');
    return { seeded: false };
  }

  const connection = await db.pool.getConnection();
  try {
    await connection.beginTransaction();

    const ensureUser = async (mobile, customerCode) => {
      const [rows] = await connection.execute(
        `SELECT id FROM ${TABLES.USERS} WHERE mobile = ? LIMIT 1`,
        [mobile]
      );
      if (rows[0]) return rows[0].id;
      const [ins] = await connection.execute(
        `INSERT INTO ${TABLES.USERS} (uuid, customer_code, mobile, role, status, is_mobile_verified)
         VALUES (?, ?, ?, 'user', 'active', 1)`,
        [crypto.randomUUID(), customerCode, mobile]
      );
      return ins.insertId;
    };

    const ensureLoan = async ({
      userId,
      leadId,
      lan,
      contractDue,
      dueDate,
      status,
    }) => {
      const [rows] = await connection.execute(
        `SELECT id FROM ${TABLES.LOAN_APPLICATIONS} WHERE loan_account_number = ? LIMIT 1`,
        [lan]
      );
      if (rows[0]) return rows[0].id;
      const [ins] = await connection.execute(
        `INSERT INTO ${TABLES.LOAN_APPLICATIONS}
           (user_id, lead_id, loan_account_number, principal_amount, tenure_days,
            interest_rate_per_day, processing_fee_percent, processing_fee_amount,
            interest_amount, total_payable, due_date, application_status,
            contract_repayment_amount, approved_amount, disbursed_at, closed_at)
         VALUES (?, ?, ?, ?, 30, 0.0010, 10.00, 1000.00, 500.00, ?, ?, ?, ?, ?, ?, ?)`,
        [
          userId,
          leadId,
          lan,
          Math.round(contractDue * 0.9),
          contractDue,
          dueDate,
          status,
          contractDue,
          Math.round(contractDue * 0.9),
          `${dueDate} 10:00:00`,
          status === 'closed' ? `${dueDate} 18:00:00` : null,
        ]
      );
      return ins.insertId;
    };

    const ensureRepayment = async (loanId, userId, amount, dueDate) => {
      const [rows] = await connection.execute(
        `SELECT id FROM ${TABLES.REPAYMENTS} WHERE loan_application_id = ? LIMIT 1`,
        [loanId]
      );
      if (rows[0]) return rows[0].id;
      const [ins] = await connection.execute(
        `INSERT INTO ${TABLES.REPAYMENTS}
           (loan_application_id, user_id, emi_number, amount, due_date, status)
         VALUES (?, ?, 1, ?, ?, 'paid')`,
        [loanId, userId, amount, dueDate]
      );
      return ins.insertId;
    };

    const insertPunchWithLedger = async ({
      loanId,
      userId,
      repaymentId,
      amount,
      referenceNo,
      collectionDate,
      collectionType,
      remarks,
      txPrefix,
    }) => {
      const [punchIns] = await connection.execute(
        `INSERT INTO ${TABLES.COLLECTION_PUNCHES}
           (loan_application_id, repayment_id, reference_amount, collected_amount, reference_no,
            payment_mode, collection_date, collection_type, status, remarks, requested_at, approved_at)
         VALUES (?, ?, ?, ?, ?, 'BANK_TRANSFER', ?, ?, 'approved', ?, NOW(), NOW())`,
        [loanId, repaymentId, amount, amount, referenceNo, collectionDate, collectionType, remarks]
      );
      const punchId = punchIns.insertId;
      const txId = `${txPrefix}-${punchId}-${Date.now()}${Math.floor(Math.random() * 1000)}`;
      await connection.execute(
        `INSERT INTO tbl_ledger_entries
           (transaction_id, loan_application_id, user_id, account_type, account_name, debit, credit, entry_type, description)
         VALUES (?, ?, ?, 'asset', 'Cash_At_Bank', ?, 0, 'REPAYMENT', ?)`,
        [txId, loanId, userId, amount, `Collection punch ${referenceNo || ''}`.trim()]
      );
      await connection.execute(
        `INSERT INTO tbl_ledger_entries
           (transaction_id, loan_application_id, user_id, account_type, account_name, debit, credit, entry_type, description)
         VALUES (?, ?, ?, 'asset', 'Loan_Receivable', 0, ?, 'REPAYMENT', 'Principal repayment')`,
        [txId, loanId, userId, amount]
      );
      return punchId;
    };

    if (!existing19) {
      const userId = await ensureUser('9000000019', 'CUSFIX019');
      const loanId = await ensureLoan({
        userId,
        leadId: 'LMFIX019',
        lan: 'IR000019',
        contractDue: 16458,
        dueDate: '2026-11-26',
        status: 'closed',
      });
      const repaymentId = await ensureRepayment(loanId, userId, 16458, '2026-11-26');
      await insertPunchWithLedger({
        loanId,
        userId,
        repaymentId,
        amount: 16458,
        referenceNo: '6330 4949 68',
        collectionDate: '2026-11-26',
        collectionType: 'full_payment',
        remarks: 'Closed',
        txPrefix: 'COLL-PUNCH',
      });
      await insertPunchWithLedger({
        loanId,
        userId,
        repaymentId,
        amount: 16458,
        referenceNo: '6330 4949 68',
        collectionDate: '2026-11-26',
        collectionType: 'part_payment',
        remarks: 'Closed',
        txPrefix: 'COLL-PART',
      });
      console.log('Seeded IR000019 duplicate UTR punches');
    }

    if (!existing42) {
      const userId = await ensureUser('9000000042', 'CUSFIX042');
      const loanId = await ensureLoan({
        userId,
        leadId: 'LMFIX042',
        lan: 'IR000042',
        contractDue: 18131,
        dueDate: '2026-11-26',
        status: 'disbursed',
      });
      const repaymentId = await ensureRepayment(loanId, userId, 18131, '2026-11-26');
      await insertPunchWithLedger({
        loanId,
        userId,
        repaymentId,
        amount: 5000,
        referenceNo: '669756698418',
        collectionDate: '2026-11-27',
        collectionType: 'part_payment',
        remarks: 'part payment',
        txPrefix: 'COLL-PART',
      });
      await insertPunchWithLedger({
        loanId,
        userId,
        repaymentId,
        amount: 13500,
        referenceNo: '669704449301',
        collectionDate: '2026-11-27',
        collectionType: 'full_payment',
        remarks: 'Closure; excess Rs 369',
        txPrefix: 'COLL-PUNCH',
      });
      // Orphan residual: raw ledger cash, no punch mapping / no UTR / no source date
      const orphanTx = `LEDGER-ORPHAN-319-${Date.now()}`;
      await connection.execute(
        `INSERT INTO tbl_ledger_entries
           (transaction_id, loan_application_id, user_id, account_type, account_name, debit, credit, entry_type, description)
         VALUES (?, ?, ?, 'asset', 'Cash_At_Bank', 319, 0, 'REPAYMENT', 'orphan residual')`,
        [orphanTx, loanId, userId]
      );
      await connection.execute(
        `INSERT INTO tbl_ledger_entries
           (transaction_id, loan_application_id, user_id, account_type, account_name, debit, credit, entry_type, description)
         VALUES (?, ?, ?, 'revenue', 'Interest_Income', 0, 319, 'REPAYMENT', 'orphan residual')`,
        [orphanTx, loanId, userId]
      );
      console.log('Seeded IR000042 with orphan ₹319 ledger line');
    }

    await connection.commit();
    return { seeded: true };
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function main() {
  const dryRun = hasFlag('--dry-run');
  const seedLocal = hasFlag('--seed-local');

  await ensureReversedStatusEnum();
  if (seedLocal) {
    await seedLocalFixturesIfNeeded();
  }

  const result = await applyPaymentsLedgerCheckFixes({ dryRun, adminId: null });
  console.log(JSON.stringify(result, null, 2));

  const failed = [result.madhusudan, result.zameer].filter((r) => r && r.ok === false);
  if (failed.length) {
    console.error('\nSome loans were not found. Use --seed-local on an empty local DB, or run against the DB that holds production MIS data.');
    process.exitCode = 2;
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    try {
      await db.pool.end();
    } catch (_) {
      /* ignore */
    }
  });
