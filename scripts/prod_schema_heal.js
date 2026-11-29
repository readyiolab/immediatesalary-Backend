const mysql = require('mysql2/promise');
const { getMysqlPoolOptions } = require('../config/mysqlConnectionOptions');

async function healProductionDatabase() {
  console.log('Connecting to database...');
  const pool = mysql.createPool({
    ...getMysqlPoolOptions(),
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
  });

  try {
    console.log('Checking for missing columns...');

    // 1. Check for performance_score in tbl_admins
    const [adminColumns] = await pool.query(`SHOW COLUMNS FROM tbl_admins LIKE 'performance_score'`);
    if (adminColumns.length === 0) {
      console.log('Missing performance_score detected. Adding column...');
      await pool.query('ALTER TABLE `tbl_admins` ADD COLUMN `performance_score` DECIMAL(3,2) DEFAULT 1.00 AFTER `role_id`');
      console.log('✅ Added `performance_score` to `tbl_admins`.');
    } else {
      console.log('✅ `performance_score` already exists.');
    }

    // 2. Check for daily_target in tbl_admins (often added alongside)
    const [targetColumns] = await pool.query(`SHOW COLUMNS FROM tbl_admins LIKE 'daily_target'`);
    if (targetColumns.length === 0) {
      console.log('Missing daily_target detected. Adding column...');
      await pool.query('ALTER TABLE `tbl_admins` ADD COLUMN `daily_target` INT DEFAULT 10 AFTER `performance_score`');
      console.log('✅ Added `daily_target` to `tbl_admins`.');
    } else {
      console.log('✅ `daily_target` already exists.');
    }

    // 3. Performance Indexes Check
    const tablesToIndex = [
      { table: 'tbl_application_steps', column: 'loan_application_id', indexName: 'idx_steps_loan_app_id' },
      { table: 'tbl_loan_repayments', column: 'loan_application_id', indexName: 'idx_emi_loan_app_id' },
      { table: 'tbl_bre_evaluations', column: 'loan_application_id', indexName: 'idx_eval_loan_app_id' },
      { table: 'tbl_bre_evaluations', column: 'user_id', indexName: 'idx_eval_user_id' },
      { table: 'tbl_video_declarations', column: 'loan_application_id', indexName: 'idx_vd_loan_app_id' },
      { table: 'tbl_video_declarations', column: 'user_id', indexName: 'idx_vd_user_id' },
      { table: 'tbl_esign_documents', column: 'loan_application_id', indexName: 'idx_esign_loan_app_id' },
      { table: 'tbl_status_history', column: 'application_id', indexName: 'idx_sh_app_id' },
      { table: 'tbl_admin_audit_logs', column: 'admin_id', indexName: 'idx_audit_admin_id' }
    ];

    console.log('\nChecking for missing performance indexes...');
    for (const item of tablesToIndex) {
      const [tableExists] = await pool.query(`SHOW TABLES LIKE ?`, [item.table]);
      if (tableExists.length === 0) {
        console.log(`⚠️  Table ${item.table} not found, skipping index...`);
        continue;
      }

      const [indexRows] = await pool.query(`SHOW INDEX FROM \`${item.table}\` WHERE Key_name = ?`, [item.indexName]);
      if (indexRows.length === 0) {
        console.log(`Adding missing index ${item.indexName} on ${item.table}(${item.column})...`);
        try {
          await pool.query(`ALTER TABLE \`${item.table}\` ADD INDEX \`${item.indexName}\` (\`${item.column}\`)`);
          console.log(`✅ Index ${item.indexName} added.`);
        } catch (idxErr) {
          console.error(`❌ Failed to add index ${item.indexName}:`, idxErr.message);
        }
      } else {
        console.log(`✅ Index ${item.indexName} already exists.`);
      }
    }

    console.log('\n✅ Database healing complete. Payload size and query performance optimized.');
  } catch (error) {
    console.error('Error healing database:', error);
  } finally {
    await pool.end();
  }
}

healProductionDatabase();
