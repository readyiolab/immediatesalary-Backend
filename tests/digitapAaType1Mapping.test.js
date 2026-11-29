/**
 * Digitap AA type1 -> bank metrics / normalizer
 */
const fixture = require('./fixtures/digitap-aa-type1-aubank.json');
const { isType1AaReport, mapDigitapAaType1 } = require('../modules/credit-decision/integrations/digitapAaType1Mapper');
const { normalizeDigitapBankReport } = require('../modules/credit-decision/integrations/digitapBankReportNormalizer');
const { extractBankFeatures } = require('../modules/credit-decision/features/bankFeatureExtractor');
const { BANK_FEATURE_COUNT } = require('../modules/credit-decision/features/featureSchema');

describe('digitap AA type1 bank mapping', () => {
  test('detects type1 AA report', () => {
    expect(isType1AaReport(fixture)).toBe(true);
  });

  test('maps metrics and UI tables from transactions', () => {
    const mapped = mapDigitapAaType1(fixture);
    expect(mapped.ready).toBe(true);
    expect(mapped.aaReportSubset.avg_balance).toBeGreaterThan(0);
    expect(mapped.aaReportSubset.estimated_monthly_income).toBeGreaterThan(0);
    expect(mapped.aaReportSubset.bounce_count).toBeGreaterThanOrEqual(1);
    expect(mapped.aaReportSubset.salary_credit_consistency_pct).toBeGreaterThan(0);
    expect(mapped.ui.accounts.length).toBe(1);
    expect(mapped.ui.monthly.length).toBeGreaterThanOrEqual(3);
    expect(mapped.ui.recent_transactions.length).toBeGreaterThan(0);
    expect(mapped.analyticsPayload.monthly_breakup.length).toBeGreaterThan(0);
  });

  test('normalizer returns ready without fixture gate', () => {
    delete process.env.DIGITAP_BANK_MAPPING_ENABLED;
    const result = normalizeDigitapBankReport(fixture);
    expect(result.ready).toBe(true);
    expect(result.reason).toBeNull();
    expect(result.aaReport.mapping_pending).toBe(false);
    expect(result.aaReport.avg_balance).toBeGreaterThan(0);
    expect(result.aaReport.ui.accounts.length).toBe(1);
  });

  test('extractBankFeatures maps bank coverage from analyser payload', () => {
    const mapped = mapDigitapAaType1(fixture);
    const extracted = extractBankFeatures(mapped.analyticsPayload, {
      lookbackMonths: 6,
      thinAaReport: mapped.aaReportSubset,
    });
    const mappedCount = Object.values(extracted.availability).filter((v) => v === 'mapped' || v === 'derived').length;
    expect(mappedCount).toBeGreaterThan(20);
    expect(extracted.aaReportSubset.avg_balance).toBeGreaterThan(0);
    expect(BANK_FEATURE_COUNT).toBe(300);
  });

  test('DIGITAP_BANK_MAPPING_ENABLED=false forces stage 1', () => {
    process.env.DIGITAP_BANK_MAPPING_ENABLED = 'false';
    const result = normalizeDigitapBankReport(fixture);
    expect(result.ready).toBe(false);
    expect(result.reason).toBe('DIGITAP_BANK_REPORT_MAPPING_PENDING');
    delete process.env.DIGITAP_BANK_MAPPING_ENABLED;
  });
});
