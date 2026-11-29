/**
 * Micro-benchmark / scale harness for identity batch matching.
 * Does NOT invent numbers — prints measured timings for the environment it runs in.
 *
 * Usage:
 *   node scripts/fraud_identity_perf_harness.js [--seed=1000]
 *
 * Modes:
 * - Without --seed: measures SQL build + in-memory batch grouping + cache stats APIs (no DB write).
 * - With --seed=N: inserts N synthetic observation rows (requires DB + migration 181/182), then times batch lookup.
 */
require('dotenv').config();
const crypto = require('crypto');
const db = require('../config/database');
const TABLES = require('../config/tables');
const {
  buildBatchPeerSql,
  findPeersByFingerprintsBatch,
  fingerprintFor,
} = require('../services/fraud/identityObservationService');
const identityMatchCache = require('../services/fraud/identityMatchCache');

function sha(s) {
  return crypto.createHash('sha256').update(s).digest('hex');
}

function parseSeed() {
  const arg = process.argv.find((a) => a.startsWith('--seed='));
  if (!arg) return 0;
  return Math.max(0, parseInt(arg.split('=')[1], 10) || 0);
}

async function measure(label, fn) {
  const t0 = process.hrtime.bigint();
  const result = await fn();
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  console.log(`${label}: ${ms.toFixed(2)} ms`);
  return { ms, result };
}

async function main() {
  const seed = parseSeed();
  identityMatchCache.resetStats();

  console.log('=== Fraud identity perf harness ===');
  console.log(`seed=${seed || '(none — unit/micro only)'}`);

  await measure('buildBatchPeerSql(8)', async () => buildBatchPeerSql(8));

  const pairs = [
    { idType: 'pan', fingerprint: sha('PAN|PERFTESTAAAA') },
    { idType: 'mobile', fingerprint: sha('MOB|9999999999') },
    { idType: 'bank', fingerprint: fingerprintFor('bank', '123456789012', { account_number: '123456789012', ifsc_code: 'HDFC0001234' }) },
  ].filter((p) => p.fingerprint);

  if (!seed) {
    console.log('Cache stats (cold):', identityMatchCache.getStats());
    console.log('Skip DB seed. Pass --seed=1000 to insert synthetic rows and time batch lookup.');
    await db.close().catch(() => {});
    process.exit(0);
  }

  const userBase = 900000000;
  const batchSize = 200;
  let inserted = 0;
  const tSeed0 = process.hrtime.bigint();

  for (let i = 0; i < seed; i += batchSize) {
    const chunk = Math.min(batchSize, seed - i);
    const values = [];
    const params = [];
    for (let j = 0; j < chunk; j++) {
      const n = i + j;
      const idType = n % 3 === 0 ? 'pan' : n % 3 === 1 ? 'mobile' : 'bank';
      const fp =
        idType === 'pan'
          ? pairs[0].fingerprint
          : idType === 'mobile'
            ? pairs[1].fingerprint
            : pairs[2].fingerprint;
      values.push('(?,?,?,?,?,?)');
      params.push(userBase + n, null, idType, fp, '****', 'perf_harness');
    }
    try {
      await db.query(
        `INSERT INTO ${TABLES.IDENTITY_OBSERVATIONS}
           (user_id, loan_application_id, id_type, fingerprint, raw_value_masked, source)
         VALUES ${values.join(',')}
         ON DUPLICATE KEY UPDATE observed_at = CURRENT_TIMESTAMP`,
        params
      );
      inserted += chunk;
    } catch (err) {
      console.error('Seed insert failed:', err.message);
      break;
    }
  }

  const seedMs = Number(process.hrtime.bigint() - tSeed0) / 1e6;
  console.log(`Seeded ~${inserted} observation rows in ${seedMs.toFixed(2)} ms`);

  identityMatchCache.resetStats();
  const { ms: batchMs, result } = await measure('findPeersByFingerprintsBatch (cold)', () =>
    findPeersByFingerprintsBatch(pairs, { excludeUserId: 1, limit: 200 })
  );
  console.log(`Peers returned: ${(result || []).length}`);
  console.log('Cache stats after cold:', identityMatchCache.getStats());

  const { ms: warmMs, result: warm } = await measure('findPeersByFingerprintsBatch (warm cache)', () =>
    findPeersByFingerprintsBatch(pairs, { excludeUserId: 1, limit: 200 })
  );
  console.log(`Peers returned (warm): ${(warm || []).length}`);
  console.log('Cache stats after warm:', identityMatchCache.getStats());
  console.log(`Cold ${batchMs.toFixed(2)} ms / warm ${warmMs.toFixed(2)} ms`);

  // Cleanup harness rows
  try {
    await db.query(`DELETE FROM ${TABLES.IDENTITY_OBSERVATIONS} WHERE source = 'perf_harness'`);
    console.log('Cleaned perf_harness observations');
  } catch (err) {
    console.warn('Cleanup:', err.message);
  }

  await db.close().catch(() => {});
  process.exit(0);
}

main().catch(async (err) => {
  console.error(err);
  await db.close().catch(() => {});
  process.exit(1);
});
