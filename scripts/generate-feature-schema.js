/**
 * One-shot generator: writes featureSchema.json from parsed guide JSON.
 * Run: node scripts/generate-feature-schema.js
 */
const fs = require('fs');
const path = require('path');

const bank = require('../tmp-bank-features.json');
const bureau = require('../tmp-bureau-features.json');

const seen = new Set();
const bankClean = bank.map((f) => {
  let name = f.name;
  if (seen.has(name) && name === 'payday_loan_recency_days') {
    name = 'days_since_latest_payday';
  }
  seen.add(name);
  return { ...f, name, source: 'bank' };
});

const bureauClean = bureau.map((f) => {
  let name = f.name;
  if (name === 'foir') name = 'foir_bureau';
  return { ...f, name, source: 'bureau' };
});

function mapDtype(d) {
  const s = String(d || '').toLowerCase();
  if (s.includes('binary')) return 'binary';
  if (s.includes('int')) return 'integer';
  if (s.includes('date')) return 'date';
  if (s.includes('string') || s.includes('categor') || s.includes('ordinal') || s.includes('band')) {
    return 'categorical';
  }
  return 'float';
}

function mapRisk(r) {
  const s = String(r || '').toLowerCase();
  if (s.includes('high')) return 'high';
  if (s.includes('medium')) return 'medium';
  if (s.includes('low')) return 'low';
  return 'medium';
}

const features = [
  ...bankClean.map((f, i) => ({
    index: i + 1,
    name: f.name,
    source: 'bank',
    category: f.category,
    dtype: mapDtype(f.dtype),
    direction: f.direction || null,
    risk_tier: mapRisk(f.risk),
    formula: f.formula || null,
  })),
  ...bureauClean.map((f, i) => ({
    index: 300 + i + 1,
    name: f.name,
    source: 'bureau',
    category: f.category,
    dtype: mapDtype(f.dtype),
    direction: null,
    risk_tier: 'medium',
    formula: f.description || null,
  })),
];

if (features.length !== 504) {
  throw new Error(`Expected 504 features, got ${features.length}`);
}
if (new Set(features.map((f) => f.name)).size !== 504) {
  throw new Error('Duplicate feature names after clean');
}

const outDir = path.join(__dirname, '../modules/credit-decision/features/data');
fs.mkdirSync(outDir, { recursive: true });

fs.writeFileSync(
  path.join(outDir, 'featureSchema.json'),
  JSON.stringify(features, null, 2) + '\n'
);

const schema = require('../modules/credit-decision/features/featureSchema');
schema.assertSchemaIntegrity();
console.log('Wrote featureSchema.json', schema.FEATURE_SCHEMA_VERSION, schema.TOTAL_FEATURE_COUNT);
