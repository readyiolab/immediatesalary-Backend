/**
 * Ensure Digitap Credit Analytics live gate is enabled in .env (idempotent).
 * Does not print secret values. Safe to run on production before pm2 reload.
 *
 * Usage: node scripts/ensure-digitap-credit-live.js
 */
const fs = require('fs');
const path = require('path');

const ENV_PATH = path.resolve(__dirname, '..', '.env');
const KEY = 'DIGITAP_CREDIT_LIVE_ENABLED';
const WANT = 'true';

function main() {
  if (!fs.existsSync(ENV_PATH)) {
    console.error(`❌ Missing .env at ${ENV_PATH}`);
    process.exit(1);
  }

  let raw = fs.readFileSync(ENV_PATH, 'utf8');
  const lineRe = new RegExp(`^\\s*${KEY}\\s*=\\s*.*$`, 'm');
  const hasKey = lineRe.test(raw);
  const isTrue = new RegExp(`^\\s*${KEY}\\s*=\\s*true\\s*$`, 'mi').test(raw);

  if (isTrue) {
    console.log(`✅ ${KEY}=true already set in .env`);
  } else if (hasKey) {
    raw = raw.replace(lineRe, `${KEY}=${WANT}`);
    fs.writeFileSync(ENV_PATH, raw, 'utf8');
    console.log(`✅ Updated ${KEY}=true in .env`);
  } else {
    const suffix = raw.endsWith('\n') || raw.length === 0 ? '' : '\n';
    fs.writeFileSync(ENV_PATH, `${raw}${suffix}${KEY}=${WANT}\n`, 'utf8');
    console.log(`✅ Appended ${KEY}=true to .env`);
  }

  const clientIdSet = /^\s*DIGITAP_CLIENT_ID\s*=\s*\S+/m.test(raw);
  const clientSecretSet = /^\s*DIGITAP_CLIENT_SECRET\s*=\s*\S+/m.test(raw);
  console.log(
    clientIdSet && clientSecretSet
      ? '✅ DIGITAP_CLIENT_ID / DIGITAP_CLIENT_SECRET are present (values not shown)'
      : '⚠️  DIGITAP_CLIENT_ID or DIGITAP_CLIENT_SECRET missing — CRIF will fail with DIGITAP_CREDIT_CONFIG after live gate opens'
  );
  console.log('Next: pm2 reload ecosystem.config.js --env production --update-env');
}

main();
