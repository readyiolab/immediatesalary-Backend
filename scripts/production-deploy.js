#!/usr/bin/env node
/**
 * Production deployment runner (safe — does NOT drop the database).
 *
 * Local dev fresh install:  npm run db:rebuild     (DESTROYS all data)
 * Production / staging:     npm run prod:deploy   (incremental only)
 *
 * Usage:
 *   node scripts/production-deploy.js
 *   node scripts/production-deploy.js --with-s3
 *   node scripts/production-deploy.js --migrate-only
 *   node scripts/production-deploy.js --with-s3 --heal
 *   node scripts/production-deploy.js --dry-run
 */
const { execSync } = require('child_process');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });

const ROOT = path.join(__dirname, '..');

const args = new Set(process.argv.slice(2));
const dryRun = args.has('--dry-run');
const migrateOnly = args.has('--migrate-only');
const withS3 = args.has('--with-s3');
const withHeal = args.has('--heal');

const REQUIRED_ENV = ['DB_HOST', 'DB_USER', 'DB_NAME', 'JWT_SECRET'];
const S3_ENV = ['AWS_BUCKET'];

function log(msg) {
  console.log(msg);
}

function runStep(title, command) {
  log(`\n▶ ${title}`);
  if (dryRun) {
    log(`  [dry-run] ${command}`);
    return;
  }
  execSync(command, { cwd: ROOT, stdio: 'inherit', env: process.env });
  log(`✅ ${title}`);
}

function checkEnv(keys, label) {
  const missing = keys.filter((k) => !process.env[k]);
  if (missing.length) {
    console.error(`\n❌ Missing ${label} env: ${missing.join(', ')}`);
    console.error('   Set them in fintech-backend/.env before deploying.\n');
    process.exit(1);
  }
}

function main() {
  log('\n═══════════════════════════════════════════════════════════');
  log('  Lendigo MicroCare — PRODUCTION DEPLOY');
  log('  (incremental migrations — existing data is preserved)');
  log('═══════════════════════════════════════════════════════════');

  if (process.env.ALLOW_DB_REBUILD === 'true') {
    console.error('\n⚠️  ALLOW_DB_REBUILD=true is set. Unset this on production servers.');
    console.error('   Use npm run db:rebuild only on local/dev machines.\n');
    process.exit(1);
  }

  checkEnv(REQUIRED_ENV, 'required');

  if (withS3) {
    checkEnv(S3_ENV, 'S3');
  }

  const steps = [];

  if (process.env.DB_SSL === 'true') {
    steps.push({
      title: '0 — RDS SSL CA bundle (certs/global-bundle.pem)',
      command: 'npm run rds:ca-bundle',
      skip: false,
    });
  }

  steps.push({
    title: '1/4 — MySQL incremental migrations (tbl_migrations)',
    command: 'node config/migrate.js',
    skip: false,
  });

  if (!migrateOnly) {
    steps.push({
      title: '2/4 — BRE policies & rules deploy',
      command: 'node scripts/deploy_bre_robust.js',
      skip: false,
    });
  }

  if (withHeal && !migrateOnly) {
    steps.push({
      title: '3/4 — Schema heal (idempotent column/index checks)',
      command: 'node scripts/prod_schema_heal.js',
      skip: false,
    });
  }

  if (withS3) {
    steps.push({
      title: `${withHeal && !migrateOnly ? '4/4' : migrateOnly ? '2/2' : '3/3'} — S3 production config (versioning, SSE, lifecycle)`,
      command: 'node scripts/apply-s3-production-config.js',
      skip: false,
    });
    steps.push({
      title: 'S3 CORS (browser direct upload)',
      command: 'node scripts/apply-s3-cors.js',
      skip: false,
    });
  }

  for (const step of steps) {
    if (!step.skip) {
      runStep(step.title, step.command);
    }
  }

  log('\n═══════════════════════════════════════════════════════════');
  log('  DEPLOY FINISHED');
  log('═══════════════════════════════════════════════════════════');
  log('\nNext steps:');
  log('  1. Restart API: npm run pm2:restart   (or your process manager)');
  log('  2. Deploy frontend build to hosting');
  log('  3. Smoke-test: login, loan apply, selfie upload, admin application open');
  if (!withS3) {
    log('  4. First-time S3: npm run prod:deploy:s3');
  }
  log('');
}

main();
