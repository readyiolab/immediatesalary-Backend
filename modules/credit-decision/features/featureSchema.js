/**
 * Canonical 504-feature credit decisioning schema (300 bank + 204 bureau).
 * FEATURE_SCHEMA_VERSION is the single source of truth for extractors, export, and tests.
 * Feature definitions live in data/featureSchema.json.
 * Do not rename features without bumping FEATURE_SCHEMA_VERSION.
 */

const FEATURE_SCHEMA_VERSION = 'v1';

const FEATURES = require('./data/featureSchema.json');

const FEATURE_BY_NAME = Object.fromEntries(FEATURES.map((f) => [f.name, f]));
const BANK_FEATURE_NAMES = FEATURES.filter((f) => f.source === 'bank').map((f) => f.name);
const BUREAU_FEATURE_NAMES = FEATURES.filter((f) => f.source === 'bureau').map((f) => f.name);
const ALL_FEATURE_NAMES = FEATURES.map((f) => f.name);

const BANK_FEATURE_COUNT = BANK_FEATURE_NAMES.length;
const BUREAU_FEATURE_COUNT = BUREAU_FEATURE_NAMES.length;
const TOTAL_FEATURE_COUNT = ALL_FEATURE_NAMES.length;

function emptyFeatureVector() {
  const features = {};
  const availability = {};
  for (const name of ALL_FEATURE_NAMES) {
    features[name] = null;
    availability[name] = 'unavailable';
  }
  return { features, availability };
}

function assertSchemaIntegrity() {
  if (BANK_FEATURE_COUNT !== 300) {
    throw new Error(`featureSchema bank count ${BANK_FEATURE_COUNT} !== 300`);
  }
  if (BUREAU_FEATURE_COUNT !== 204) {
    throw new Error(`featureSchema bureau count ${BUREAU_FEATURE_COUNT} !== 204`);
  }
  if (TOTAL_FEATURE_COUNT !== 504) {
    throw new Error(`featureSchema total ${TOTAL_FEATURE_COUNT} !== 504`);
  }
  if (new Set(ALL_FEATURE_NAMES).size !== TOTAL_FEATURE_COUNT) {
    throw new Error('featureSchema has duplicate feature names');
  }
}

module.exports = {
  FEATURE_SCHEMA_VERSION,
  FEATURES,
  FEATURE_BY_NAME,
  BANK_FEATURE_NAMES,
  BUREAU_FEATURE_NAMES,
  ALL_FEATURE_NAMES,
  BANK_FEATURE_COUNT,
  BUREAU_FEATURE_COUNT,
  TOTAL_FEATURE_COUNT,
  emptyFeatureVector,
  assertSchemaIntegrity,
};
