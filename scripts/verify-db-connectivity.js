/**
 * Immediate Salary - RDS / Database Connectivity Test Script
 * Run this on the EC2 instance:
 *   node scripts/verify-db-connectivity.js
 */

require('dotenv').config();
const mysql = require('mysql2/promise');
const {
  dbHost,
  dbPort,
  dbUser,
  dbPass,
  dbName,
  dbSsl,
} = require('../config/dotenvConfig');

async function testDatabase() {
  console.log('\n=== Immediate Salary RDS Database Verification ===');
  console.log(`DB Host:     ${dbHost || '❌ NOT SET'}`);
  console.log(`DB Port:     ${dbPort || 3306}`);
  console.log(`DB User:     ${dbUser || '❌ NOT SET'}`);
  console.log(`DB Password: ${dbPass ? '********' : '❌ NOT SET'}`);
  console.log(`DB Name:     ${dbName || '❌ NOT SET'}`);
  console.log(`DB SSL:      ${dbSsl ? 'Enabled' : 'Disabled'}`);

  if (!dbHost || !dbUser) {
    console.error('\n❌ Error: DB_HOST and DB_USER are required in .env');
    process.exit(1);
  }

  // Step 1: Connect to MySQL server (without specific database)
  console.log('\n1. Connecting to MySQL host...');
  let connection;
  try {
    connection = await mysql.createConnection({
      host: dbHost,
      port: dbPort || 3306,
      user: dbUser,
      password: dbPass || '',
      connectTimeout: 10000,
    });
    console.log('✅ Success: Connected to MySQL host successfully!');
  } catch (err) {
    console.error('\n❌ Could not connect to MySQL host:');
    console.error(`Code:    ${err.code || 'UNKNOWN'}`);
    console.error(`Message: ${err.message}`);

    if (err.code === 'ETIMEDOUT' || err.code === 'ECONNREFUSED') {
      console.error('\n👉 DIAGNOSIS: Connection Timed Out / Refused.');
      console.error('Make sure RDS Security Group allows Inbound traffic on port 3306:');
      console.error('1. In AWS Console → RDS → Databases → Click your database.');
      console.error('2. Under "Connectivity & security", click the "VPC security groups" link.');
      console.error('3. Click "Edit inbound rules" → Add rule:');
      console.error('   Type: MYSQL/Aurora (Port 3306)');
      console.error('   Source: EC2 Security Group OR 0.0.0.0/0 (or EC2 Private IP).');
      console.error('   Save rules and retry.\n');
    } else if (err.code === 'ER_ACCESS_DENIED_ERROR') {
      console.error('\n👉 DIAGNOSIS: Wrong Username or Password.');
      console.error('Check your DB_USER (usually admin or root) and DB_PASS in .env.\n');
    }
    process.exit(1);
  }

  // Step 2: Check or create target database
  try {
    console.log(`\n2. Checking database "${dbName}"...`);
    const [dbs] = await connection.query('SHOW DATABASES LIKE ?', [dbName]);
    if (dbs.length === 0) {
      console.log(`Database "${dbName}" does not exist yet. Creating it now...`);
      await connection.query(`CREATE DATABASE IF NOT EXISTS \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`);
      console.log(`✅ Success: Database "${dbName}" created successfully!`);
    } else {
      console.log(`✅ Success: Database "${dbName}" exists and is ready!`);
    }

    // Switch to database and run test query
    await connection.changeUser({ database: dbName });
    const [result] = await connection.query('SELECT 1 + 1 AS testResult');
    console.log(`✅ Query test passed: 1 + 1 = ${result[0].testResult}`);

    // Check tables count
    const [tables] = await connection.query('SHOW TABLES');
    console.log(`Tables in database: ${tables.length}`);

    await connection.end();

    console.log('\n🎉 ALL DATABASE CHECKS PASSED! Your RDS database is ready to use.\n');
  } catch (err) {
    console.error('\n❌ Database query failed:');
    console.error(err.message);
    if (connection) await connection.end();
    process.exit(1);
  }
}

testDatabase();
