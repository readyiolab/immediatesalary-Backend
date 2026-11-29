# Apply Digitap enum + bank column + office OTP migrations (122–125)
# Usage on server:
#   cd /var/www/LendigoMicroCare/LendigoMicro-Backend
#   node scripts/apply-digitap-enum-migrations.js
#   pm2 restart fintech-api --update-env

const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const config = require('../config/dotenvConfig');
const { getMysqlBaseOptions } = require('../config/mysqlConnectionOptions');

async function main() {
  const conn = await mysql.createConnection({
    ...getMysqlBaseOptions(),
    multipleStatements: true,
  });
  const db = config.dbName;
  console.log(`Using database ${db}`);
  await conn.query(`CREATE DATABASE IF NOT EXISTS \`${db}\``);
  await conn.query(`USE \`${db}\``);
  await conn.query(`
    CREATE TABLE IF NOT EXISTS tbl_migrations (
      id INT AUTO_INCREMENT PRIMARY KEY,
      filename VARCHAR(255) UNIQUE NOT NULL,
      applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB
  `);

  const files = [
    '122_digitap_digilocker_kyc_type.sql',
    '123_digitap_esign_provider.sql',
    '124_bank_fuzzy_match_score.sql',
    '125_otp_type_verify_office_email.sql',
  ];

  for (const file of files) {
    const [rows] = await conn.query('SELECT filename FROM tbl_migrations WHERE filename = ?', [
      file,
    ]);
    if (rows.length) {
      console.log(`already applied: ${file}`);
      continue;
    }
    const sql = fs.readFileSync(path.join(__dirname, '../migrations', file), 'utf8');
    try {
      await conn.query(sql);
      await conn.query('INSERT INTO tbl_migrations (filename) VALUES (?)', [file]);
      console.log(`applied: ${file}`);
    } catch (e) {
      console.error(`failed: ${file}: ${e.message}`);
      throw e;
    }
  }

  try {
    const [kyc] = await conn.query("SHOW COLUMNS FROM tbl_ekyc_verifications LIKE 'kyc_type'");
    console.log('kyc_type Type:', kyc[0]?.Type);
  } catch (e) {
    console.warn('tbl_ekyc_verifications not ready:', e.message);
  }
  try {
    const [esign] = await conn.query("SHOW COLUMNS FROM tbl_esign_documents LIKE 'esign_provider'");
    console.log('esign_provider Type:', esign[0]?.Type);
  } catch (e) {
    console.warn('tbl_esign_documents not ready:', e.message);
  }
  try {
    const [otp] = await conn.query("SHOW COLUMNS FROM tbl_otps LIKE 'otp_type'");
    console.log('otp_type Type:', otp[0]?.Type);
  } catch (e) {
    console.warn('tbl_otps not ready:', e.message);
  }

  await conn.end();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
