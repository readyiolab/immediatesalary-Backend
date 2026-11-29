/**
 * Production dependency audit for CI.
 * Fails on high/critical advisories except documented no-fix packages.
 *
 * Allowlist only for packages with no safe npm release (xlsx CE, extract-zip).
 * Revisit when SheetJS npm fix or exceljs migration lands.
 */
const { spawnSync } = require('child_process');

/** GHSA IDs that cannot be fixed on npm without a breaking rewrite. */
const ALLOWED_GHSA = new Set([
  // xlsx (SheetJS) — last npm release 0.18.5; patched builds are CDN-only
  'GHSA-4r6h-8v6p-xvw6',
  'GHSA-5pgg-2g8v-p4x9',
  // extract-zip — all published versions flagged; pulled by Puppeteer browser download tooling
  'GHSA-jmr9-qjv8-65gv',
  'GHSA-7pqw-9j4j-h8q3',
]);

const result = spawnSync(
  'npm',
  ['audit', '--omit=dev', '--json'],
  { encoding: 'utf8', shell: true, maxBuffer: 20 * 1024 * 1024 }
);

let report;
try {
  report = JSON.parse(result.stdout || '{}');
} catch (err) {
  console.error('Failed to parse npm audit JSON:', err.message);
  console.error(result.stdout?.slice(0, 2000));
  process.exit(1);
}

const vulns = report.vulnerabilities || {};
const blocking = [];
const allowed = [];

for (const [name, info] of Object.entries(vulns)) {
  const severity = String(info.severity || '').toLowerCase();
  if (severity !== 'high' && severity !== 'critical') continue;

  const via = Array.isArray(info.via) ? info.via : [];
  const extractGhsa = (s) => {
    const m = String(s || '').match(/GHSA-[a-z0-9-]+/i);
    return m ? m[0].toLowerCase().replace('ghsa-', 'GHSA-') : null;
  };

  const urls = via
    .filter((v) => typeof v === 'object' && v && v.url)
    .map((v) => v.url);

  const allIds = [
    ...new Set(
      via
        .flatMap((v) => {
          if (typeof v === 'string') return [extractGhsa(v)];
          if (v && typeof v === 'object') return [extractGhsa(v.url), extractGhsa(v.ghsa), extractGhsa(v.source)];
          return [];
        })
        .filter(Boolean)
    ),
  ];

  const onlyAllowed =
    allIds.length > 0 && allIds.every((id) => ALLOWED_GHSA.has(id));

  // Also allow if the package itself is xlsx/extract-zip and advisory URL is allowlisted
  const pkgAllowed =
    (name === 'xlsx' || name === 'extract-zip') &&
    (onlyAllowed ||
      urls.some((u) => {
        const id = extractGhsa(u);
        return id && ALLOWED_GHSA.has(id);
      }) ||
      allIds.length === 0);

  if (onlyAllowed || pkgAllowed) {
    allowed.push({ name, severity, ids: allIds });
    continue;
  }

  blocking.push({
    name,
    severity,
    range: info.range,
    fixAvailable: info.fixAvailable,
    ids: allIds,
    urls,
  });
}

if (allowed.length) {
  console.log('Allowed high/critical (documented no npm fix):');
  for (const a of allowed) {
    console.log(`  - ${a.name} (${a.severity}) ${a.ids.join(', ') || 'see advisory'}`);
  }
}

if (blocking.length) {
  console.error('\nBlocking high/critical vulnerabilities:');
  for (const b of blocking) {
    console.error(
      `  - ${b.name} [${b.severity}] range=${b.range || 'n/a'} fixAvailable=${JSON.stringify(b.fixAvailable)}`
    );
    if (b.ids.length) console.error(`    ${b.ids.join(', ')}`);
    if (b.urls.length) console.error(`    ${b.urls.join('\n    ')}`);
  }
  console.error('\nFix with dependency upgrades/overrides, then re-run: npm run audit:ci');
  process.exit(1);
}

console.log('\nAudit CI passed (no unallowlisted high/critical production advisories).');
process.exit(0);
