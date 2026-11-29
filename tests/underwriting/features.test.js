const { mapDigitapCrifResponse } = require('../../modules/credit-decision/integrations/digitapCrifMapper');
const { mapDigitapAaType1 } = require('../../modules/credit-decision/integrations/digitapAaType1Mapper');
const { crifFeatures } = require('../../modules/underwriting/features/crifFeatures');
const { aaSalaryFeatures } = require('../../modules/underwriting/features/aaSalaryFeatures');
const { buildFeatures } = require('../../modules/underwriting/features/featureBuilder');
const aaFixture = require('../fixtures/digitap-aa-type1-aubank.json');

describe('underwriting feature layer', () => {
  test('reads CRIF score, delinquency, enquiries and obligations from the mapped report', () => {
    const parsed = mapDigitapCrifResponse({
      result_code: 101,
      result: {
        result_json: {
          credit_report: {
            SCORE: [{ VALUE: '720' }],
            tradelines: [{
              acct_type: 'Personal Loan',
              account_status: 'Active',
              security_status: 'Unsecured',
              dpd: 45,
              'REPORTED-DT': '2026-08-01',
              installment_amt: '2500',
              current_bal: '20000',
              disbursed_amt: '50000',
              repayment_tenure: 6,
            }],
            inquiry_history: [{ 'INQUIRY-DT': '01-10-2026' }],
          },
        },
      },
    });
    const features = crifFeatures({
      available: true,
      failed: false,
      mapped: parsed.mapped,
      ageDays: 2,
      asOf: new Date('2026-10-06T00:00:00Z'),
    });
    expect(features.bureau_score).toBe(720);
    expect(features.is_ntc).toBe(0);
    expect(features.dpd_30_12m).toBe(1);
    expect(features.write_off_flag).toBe(0);
    expect(features.enquiries_7d).toBe(1);
    expect(features.active_short_term_loans).toBe(1);
    expect(features.total_obligation_emi).toBe(2500);
    expect(features.unsecured_exposure_total).toBe(20000);
    expect(features.bureau_failed).toBe(0);
  });

  test('derives a salary median from account-aggregator credits', () => {
    const mapped = mapDigitapAaType1(aaFixture);
    const salary = aaSalaryFeatures({
      available: mapped.ready,
      salaryTransactions: mapped.ui.salary_transactions,
      companyName: null,
      asOf: new Date('2026-10-06T00:00:00Z'),
    });
    expect(salary.salary_months_detected).toEqual(expect.any(Number));
    if (mapped.ui.salary_summary.detected) {
      expect(salary.salary_credit_amt).toBeGreaterThan(0);
      expect(salary.predicted_next_salary_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  test('feature snapshot keeps names out of the stored variables', () => {
    const built = buildFeatures({
      asOf: new Date('2026-10-06T00:00:00Z'),
      crif: { available: false, failed: true },
      aa: { available: false, failed: true },
      completedLoans: 1,
      repayments: [],
      age: 28,
      requestedAmount: 5000,
      employmentType: 'salaried',
      disbursalDate: '2026-10-06',
      serviceable: 1,
      fraudHit: 0,
      duplicateHit: 0,
      profileName: 'Hidden Person',
      companyName: 'Hidden Employer',
      storedScores: [],
    });
    const blob = JSON.stringify(built);
    expect(blob).not.toContain('Hidden Person');
    expect(blob).not.toContain('Hidden Employer');
    expect(built.values.bureau_failed).toBe(1);
    expect(built.values.completed_loans).toBe(1);
    expect(built.availability.age).toBe('mapped');
  });
});
