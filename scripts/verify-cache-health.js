#!/usr/bin/env node
/**
 * Production cache & migration health check.
 * Run on server: node scripts/verify-cache-health.js
 *
 * Verifies: Redis TCP env, connectivity, perf migrations 065/068/070.
 * After deploy, confirm X-Cache on repeat GET (no _ts in URL):
 *   curl -sI -H "Cookie: adminAccessToken=..." \
 *     "https://api.lendigomicrocare.com/api/v1/admin/applications?page=1&limit=20"
 * Second call within TTL should show: X-Cache: HIT-L1 or HIT-L2
 */
require('dotenv').config();

const REQUIRED_MIGRATIONS = [
  '065_api_perf_indexes.sql',
  '068_admin_list_perf_indexes.sql',
  '070_role_menu_status_access.sql',
];

const TCP_VARS = ['REDIS_HOST', 'REDIS_PORT'];

async function main() {
  let ok = true;
  const report = [];

  for (const v of TCP_VARS) {
    if (!process.env[v]) {
      ok = false;
      report.push(`FAIL: Missing env ${v} (ioredis TCP — not REST-only Upstash vars)`);
    } else {
      report.push(`OK: ${v} is set`);
    }
  }

  if (process.env.UPSTASH_REDIS_REST_URL && !process.env.REDIS_HOST) {
    report.push('WARN: UPSTASH_REDIS_REST_URL set but REDIS_HOST missing — HTTP cache uses ioredis TCP');
  }

  try {
    const redis = require('../utils/infra/redis');
    const pong = await redis.ping?.() ?? await redis.get('__health_ping__');
    report.push(`OK: Redis reachable (${pong === 'PONG' || pong === null ? 'ping' : 'get'})`);
  } catch (err) {
    ok = false;
    report.push(`FAIL: Redis connection — ${err.message}`);
  }

  try {
    const db = require('../config/database');
    const rows = await db.queryAll(
      `SELECT filename FROM tbl_migrations WHERE filename IN (${REQUIRED_MIGRATIONS.map(() => '?').join(',')})`,
      REQUIRED_MIGRATIONS
    );
    const found = new Set((rows || []).map((r) => r.filename));
    for (const f of REQUIRED_MIGRATIONS) {
      if (found.has(f)) {
        report.push(`OK: Migration applied — ${f}`);
      } else {
        ok = false;
        report.push(`FAIL: Migration missing — ${f} (run: npm run migrate)`);
      }
    }
  } catch (err) {
    ok = false;
    report.push(`FAIL: Migration check — ${err.message}`);
  }

  console.log('\n=== Cache & migration health ===\n');
  report.forEach((line) => console.log(line));
  console.log('\nX-Cache verification (manual):');
  console.log('  Repeat GET /api/v1/admin/applications?page=1&limit=20 without _ts');
  console.log('  Expect header X-Cache: HIT-L1 or HIT-L2 on second request within TTL\n');

  process.exit(ok ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
