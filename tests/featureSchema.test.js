const {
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
} = require('../modules/credit-decision/features/featureSchema');

describe('featureSchema', () => {
  test('exports the canonical public surface', () => {
    expect(FEATURE_SCHEMA_VERSION).toBe('v1');
    expect(typeof assertSchemaIntegrity).toBe('function');
    expect(typeof emptyFeatureVector).toBe('function');
    expect(Array.isArray(FEATURES)).toBe(true);
    expect(Array.isArray(BANK_FEATURE_NAMES)).toBe(true);
    expect(Array.isArray(BUREAU_FEATURE_NAMES)).toBe(true);
    expect(Array.isArray(ALL_FEATURE_NAMES)).toBe(true);
    expect(FEATURE_BY_NAME).toEqual(expect.any(Object));
  });

  test('assertSchemaIntegrity passes with 300 bank + 204 bureau = 504', () => {
    expect(() => assertSchemaIntegrity()).not.toThrow();
    expect(BANK_FEATURE_COUNT).toBe(300);
    expect(BUREAU_FEATURE_COUNT).toBe(204);
    expect(TOTAL_FEATURE_COUNT).toBe(504);
    expect(FEATURES).toHaveLength(504);
    expect(ALL_FEATURE_NAMES).toHaveLength(504);
  });

  test('emptyFeatureVector covers every schema name', () => {
    const vector = emptyFeatureVector();
    expect(Object.keys(vector.features)).toHaveLength(504);
    expect(Object.keys(vector.availability)).toHaveLength(504);
    expect(vector.features[ALL_FEATURE_NAMES[0]]).toBeNull();
    expect(vector.availability[ALL_FEATURE_NAMES[0]]).toBe('unavailable');
  });
});
