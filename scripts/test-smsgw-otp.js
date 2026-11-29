/**
 * Send one DLT OTP SMS via SMSGW (for ops testing).
 * Usage:
 *   node scripts/test-smsgw-otp.js 8299109467
 * Loads ../.env then uses buildOtpSms + sendTransactionalSms.
 */
const fs = require('fs');
const path = require('path');

const envPath = path.resolve(__dirname, '..', '.env');
if (fs.existsSync(envPath)) {
  for (const rawLine of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

// dotenvConfig / smsgwService read process.env at require-time via config module —
// clear require cache for config after env load is not needed if we set env first.
delete require.cache[require.resolve('../config/dotenvConfig')];
delete require.cache[require.resolve('../services/notification/smsgwService')];
delete require.cache[require.resolve('../utils/notification/dltSmsTemplates')];

const { buildOtpSms } = require('../utils/notification/dltSmsTemplates');
const {
  isSmsgwConfigured,
  sendTransactionalSms,
} = require('../services/notification/smsgwService');

async function main() {
  const mobile = String(process.argv[2] || process.env.SMSGW_TEST_MOBILE || '')
    .replace(/\D/g, '')
    .slice(-10);
  if (!/^[6-9]\d{9}$/.test(mobile)) {
    console.error('Usage: node scripts/test-smsgw-otp.js <10-digit-mobile>');
    process.exit(1);
  }

  console.log('SMSGW OTP test send');
  console.log(`  to:          ${mobile}`);
  console.log(`  username:    ${process.env.SMSGW_USERNAME || '(empty)'}`);
  console.log(`  from:        ${process.env.SMSGW_FROM || '(empty)'}`);
  console.log(`  pe_id:       ${process.env.SMSGW_PE_ID || '(empty)'}`);
  console.log(`  template_id: ${process.env.SMSGW_OTP_TEMPLATE_ID || '(empty)'}`);
  console.log(`  configured:  ${isSmsgwConfigured() ? 'YES' : 'NO'}`);

  if (!isSmsgwConfigured()) {
    console.error('\nSMSGW is not fully configured. Set SMSGW_USERNAME, SMSGW_PASSWORD,');
    console.error('SMSGW_FROM (6-char header), SMSGW_PE_ID, SMSGW_OTP_TEMPLATE_ID.');
    console.error('If password is literally PASSWORD, also set SMSGW_ACCEPT_LITERAL_PASSWORD=true');
    process.exit(2);
  }

  const otp = String(Math.floor(100000 + Math.random() * 900000));
  const text = buildOtpSms(otp);
  console.log('\n--- message body ---');
  console.log(text);
  console.log('----------------------\n');

  try {
    const result = await sendTransactionalSms({ mobile, text });
    console.log('SUCCESS', JSON.stringify(result, null, 2));
    console.log(`\nOTP used in message (for your check): ${otp}`);
  } catch (err) {
    console.error('FAILED:', err.message);
    process.exit(3);
  }
}

main();
