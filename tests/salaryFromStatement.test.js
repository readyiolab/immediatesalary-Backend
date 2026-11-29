const {
  companyTokens,
  extractEmployerSalaryCredits,
  attachSalaryCamSuggestion,
} = require('../services/bank/salaryFromStatement');

describe('companyTokens', () => {
  test('drops noise words and short tokens', () => {
    expect(companyTokens('Novonest biotech Pvt ltd')).toEqual(['NOVONEST', 'BIOTECH']);
  });
});

describe('extractEmployerSalaryCredits', () => {
  const company = 'Novonest biotech Pvt ltd';

  test('picks largest employer credit per month, latest 3 months', () => {
    const txns = [
      {
        date: '2026-10-29',
        amount: 69500,
        narration: 'NEFT/IDFB0040317/NOVONEST BIOTECH PRIVATE LIMITED',
      },
      {
        date: '2026-10-05',
        amount: 2000,
        narration: 'NEFT/FOO/NOVONEST BIOTECH PRIVATE LIMITED',
      },
      {
        date: '2026-09-28',
        amount: 68000,
        narration: 'NEFT/IDFB/NOVONEST BIOTECH PVT LTD SALARY',
      },
      {
        date: '2026-08-30',
        amount: 70200,
        narration: 'IMPS/NOVONEST BIOTECH/PAYROLL',
      },
      {
        date: '2026-08-15',
        amount: 50000,
        narration: 'NEFT/OTHER EMPLOYER PRIVATE LIMITED',
      },
      {
        date: '2026-07-29',
        amount: 71000,
        narration: 'NEFT/NOVONEST BIOTECH PRIVATE LIMITED',
      },
    ];

    const result = extractEmployerSalaryCredits(txns, company);
    expect(result.matched_token_count).toBe(2);
    expect(result.credits).toHaveLength(3);
    expect(result.credits[0]).toMatchObject({ date: '2026-10-29', amount: 69500 });
    expect(result.credits[1]).toMatchObject({ date: '2026-09-28', amount: 68000 });
    expect(result.credits[2]).toMatchObject({ date: '2026-08-30', amount: 70200 });
    expect(result.appraised_salary).toBe(70200);
    expect(result.source).toBe('employer_narration');
  });

  test('ignores non-matching and sub-threshold credits', () => {
    const result = extractEmployerSalaryCredits(
      [
        { date: '2026-10-01', amount: 4000, narration: 'NEFT/NOVONEST BIOTECH' },
        { date: '2026-10-02', amount: 80000, narration: 'NEFT/ACME LABS PRIVATE LIMITED' },
      ],
      company
    );
    expect(result.credits).toHaveLength(0);
    expect(result.appraised_salary).toBeNull();
  });

  test('returns empty when company name has no usable tokens', () => {
    const result = extractEmployerSalaryCredits(
      [{ date: '2026-10-01', amount: 50000, narration: 'NEFT/FOO' }],
      'Pvt Ltd'
    );
    expect(result.matched_token_count).toBe(0);
    expect(result.credits).toHaveLength(0);
  });
});

describe('attachSalaryCamSuggestion', () => {
  test('attaches suggestion from ui.recent_transactions', () => {
    const normalized = {
      ui: {
        recent_transactions: [
          {
            date: '2026-10-29',
            amount: 69500,
            narration: 'NEFT/IDFB0040317/NOVONEST BIOTECH PRIVATE LIMITED',
          },
        ],
      },
    };
    attachSalaryCamSuggestion(normalized, 'Novonest Biotech Pvt Ltd');
    expect(normalized.salary_cam_suggestion.credits).toHaveLength(1);
    expect(normalized.salary_cam_suggestion.credits[0].amount).toBe(69500);
  });
});
