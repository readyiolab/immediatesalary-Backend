#!/usr/bin/env node
/**
 * Generate (or re-generate) a professional NOC PDF for a loan and update noc_url.
 *
 * Usage:
 *   node scripts/generate_noc_pdf.js --applicationId=57
 *   node scripts/generate_noc_pdf.js --lan=LAN000015
 *   node scripts/generate_noc_pdf.js --lead=LM000056
 *   node scripts/generate_noc_pdf.js --applicationId=57 --force
 *   node scripts/generate_noc_pdf.js --all-issued [--dry-run]
 *
 * --force allows issuance when application_status is not 'closed' (ops override).
 * --all-issued rebuilds the PDF of every already-issued NOC, keeping its original issue date
 * (so the NOC number is unchanged) and updating only noc_url. No email is sent.
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const db = require('../config/database');
const TABLES = require('../config/tables');
const { getDbTimestamp } = require('../utils/common/helpers');
const {
  issueNocForApplication,
  generateAndStoreNocPdf,
} = require('../modules/loan/services/closure/nocScheduleService');
const { getNocSignDataUri } = require('../templates/nocSignAsset');

function parseArgs(argv) {
  const out = { force: false, allIssued: false, dryRun: false };
  for (const arg of argv.slice(2)) {
    if (arg === '--force') {
      out.force = true;
      continue;
    }
    if (arg === '--all-issued') {
      out.allIssued = true;
      continue;
    }
    if (arg === '--dry-run') {
      out.dryRun = true;
      continue;
    }
    const m = arg.match(/^--([^=]+)=(.*)$/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

async function resolveApplicationId(args) {
  if (args.applicationId) {
    return parseInt(args.applicationId, 10);
  }

  if (args.lan) {
    const row = await db.query(
      `SELECT id FROM ${TABLES.LOAN_APPLICATIONS}
       WHERE loan_account_number = ?
       ORDER BY id DESC LIMIT 1`,
      [args.lan]
    );
    if (!row) throw new Error(`No application for LAN ${args.lan}`);
    return row.id;
  }

  if (args.lead) {
    const row = await db.query(
      `SELECT id FROM ${TABLES.LOAN_APPLICATIONS}
       WHERE lead_id = ?
       ORDER BY id DESC LIMIT 1`,
      [args.lead]
    );
    if (!row) throw new Error(`No application for lead ${args.lead}`);
    return row.id;
  }

  throw new Error('Provide --applicationId=, --lan=, or --lead=');
}

async function regenerateAllIssued({ dryRun }) {
  const rows = await db.queryAll(
    `SELECT id, lead_id, loan_account_number, noc_issued_at
     FROM ${TABLES.LOAN_APPLICATIONS}
     WHERE noc_status = 'issued'
     ORDER BY id ASC`
  );
  console.log(`[generate_noc_pdf] ${rows.length} issued NOC(s)${dryRun ? ' (dry run — nothing will change)' : ''}`);

  let ok = 0;
  let failed = 0;
  for (const row of rows) {
    const ref = row.loan_account_number || row.lead_id || row.id;
    if (dryRun) {
      console.log(`  - application ${row.id} (${ref}), issued ${row.noc_issued_at || 'unknown'}`);
      continue;
    }
    try {
      const generated = await generateAndStoreNocPdf(row.id, {
        issuedAt: row.noc_issued_at || new Date(),
      });
      await db.update(
        TABLES.LOAN_APPLICATIONS,
        { noc_url: generated.nocUrl, updated_at: getDbTimestamp() },
        'id = ? AND noc_status = ?',
        [row.id, 'issued']
      );
      ok += 1;
      console.log(`  OK   application ${row.id} (${ref}) ${generated.nocNumber}`);
    } catch (err) {
      failed += 1;
      console.error(`  FAIL application ${row.id} (${ref}): ${err.message}`);
    }
  }

  if (!dryRun) console.log(`[generate_noc_pdf] Regenerated ${ok}, failed ${failed}`);
  return failed === 0;
}

async function main() {
  const args = parseArgs(process.argv);
  getNocSignDataUri();

  if (args.allIssued) {
    const allOk = await regenerateAllIssued({ dryRun: args.dryRun });
    process.exit(allOk ? 0 : 1);
  }

  const applicationId = await resolveApplicationId(args);
  console.log(`[generate_noc_pdf] Issuing NOC for application ${applicationId} (force=${!!args.force})...`);

  const result = await issueNocForApplication(applicationId, { force: !!args.force });

  console.log('[generate_noc_pdf] OK');
  console.log(`  NOC No. : ${result.nocNumber}`);
  console.log(`  Loan    : ${result.loanRef}`);
  console.log(`  URL     : ${result.nocUrl}`);
  console.log(`  S3 key  : ${result.s3Key}`);
  process.exit(0);
}

main().catch((err) => {
  console.error('[generate_noc_pdf] FAILED:', err.message);
  process.exit(1);
});
