/**
 * Sanity-check SMSGW / DLT OTP env without sending an SMS.
 * Usage: npm run smsgw:check
 * Loads .env via fs (no dependency on node_modules) so ops can run it anywhere.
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

const isPlaceholderPassword = (value) => {
  const v = String(value || '').trim();
  if (!v) return true;
  if (process.env.SMSGW_ACCEPT_LITERAL_PASSWORD === 'true' && /^password$/i.test(v)) {
    return false;
  }
  return /^(password|pass|changeme|secret|xxxx+|your_?password)$/i.test(v);
};

const isSmsgwConfigured = () => {
  const from = String(process.env.SMSGW_FROM || process.env.DLT_SMS_HEADER || '').trim();
  return Boolean(
    process.env.SMSGW_USERNAME &&
      process.env.SMSGW_PASSWORD &&
      !isPlaceholderPassword(process.env.SMSGW_PASSWORD) &&
      from &&
      process.env.SMSGW_PE_ID &&
      process.env.SMSGW_OTP_TEMPLATE_ID
  );
};

const mask = (value) => {
  const v = String(value || '');
  if (!v) return '(empty)';
  if (v.length <= 4) return '****';
  return `${v.slice(0, 2)}…${v.slice(-2)} (${v.length} chars)`;
};

const rows = [
  ['AUTH_SMS_OTP_ENABLED', process.env.AUTH_SMS_OTP_ENABLED || '(unset)'],
  ['SMSGW_USERNAME', process.env.SMSGW_USERNAME ? mask(process.env.SMSGW_USERNAME) : '(empty)'],
  [
    'SMSGW_PASSWORD',
    !process.env.SMSGW_PASSWORD
      ? '(empty)'
      : isPlaceholderPassword(process.env.SMSGW_PASSWORD)
        ? 'PLACEHOLDER — rejected'
        : mask(process.env.SMSGW_PASSWORD),
  ],
  ['SMSGW_FROM', process.env.SMSGW_FROM || process.env.DLT_SMS_HEADER || '(empty — required)'],
  ['SMSGW_PE_ID', process.env.SMSGW_PE_ID || '(empty)'],
  ['SMSGW_OTP_TEMPLATE_ID', process.env.SMSGW_OTP_TEMPLATE_ID || '(empty)'],
  [
    'SMSGW_BASE_URL',
    process.env.SMSGW_BASE_URL || 'https://web.smsgw.in/smsapi/httpapi.jsp (default)',
  ],
];

console.log('SMSGW config check (no SMS sent)\n');
for (const [key, value] of rows) {
  console.log(`  ${key.padEnd(28)} ${value}`);
}

const ready = isSmsgwConfigured();
console.log(`\nisSmsgwConfigured: ${ready ? 'YES' : 'NO'}`);

if (!ready) {
  console.log(`
Missing or invalid fields block OTP via SMSGW.
Fill on the production server .env (never commit secrets):
  SMSGW_USERNAME   = API username from web.smsgw.in aggregator (not SmartPing email)
  SMSGW_PASSWORD   = API password (if literally PASSWORD, set SMSGW_ACCEPT_LITERAL_PASSWORD=true)
  SMSGW_FROM       = AARSFL
  SMSGW_PE_ID      = 1701160377744344676
  SMSGW_OTP_TEMPLATE_ID = 1777179542956173348
Then: npm run pm2:reload
See docs/DLT_SMS_TEMPLATES.md
`);
  process.exitCode = 1;
} else {
  console.log('\nConfig looks complete. Request a login OTP and confirm gateway returns ackid.');
}
