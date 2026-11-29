const { execFileSync } = require('child_process');
const path = require('path');
const {
  calendarDaysBetween,
  indiaCivilDate,
  weekdayIndia,
  ensureNotSunday,
  addCalendarDays,
} = require('../utils/date/indiaCalendar');
const { calculateCam } = require('../modules/admin/services/cam/camCalculationEngine');
const { resolveCamPolicy } = require('../modules/admin/config/camPolicyDefaults');
const { diffDays } = require('../modules/underwriting/features/historyFeatures');
const { aaSalaryFeatures } = require('../modules/underwriting/features/aaSalaryFeatures');
const { termsFromDecision } = require('../modules/loan/services/application/reloanTerms');

const policy = resolveCamPolicy({
  product: { max_amount: 50000, default_interest_rate_daily: 1.0 },
  fees: { process_fee: 10.0 },
  particulars: {},
});

function camForRepay(repayDate) {
  return calculateCam(
    {
      loan_applied: '10000',
      loan_recommended: '10000',
      loan_recommended_override: 'YES',
      roi_pct: '1',
      admin_fee_pct: '10',
      gst_pct: '18',
      disbursal_date: '2026-10-07',
      repay_date: repayDate,
    },
    policy,
    { honorRecommendedOverride: true }
  );
}

describe('India civil tenure matches the Excel confirmation', () => {
  test('07 Oct to 30 Oct is 23 days, including an IST-midnight instant', () => {
    expect(calendarDaysBetween('2026-10-07', '2026-10-30')).toBe(23);
    expect(indiaCivilDate('2026-10-29T18:30:00.000Z')).toBe('2026-10-30');
    expect(calendarDaysBetween('2026-10-07', '2026-10-29T18:30:00.000Z')).toBe(23);
    expect(diffDays('2026-10-07', '2026-10-29T18:30:00.000Z')).toBe(23);
  });

  test('CAM interest is 2300 when repay is 30 Oct 00:00 IST', () => {
    const result = camForRepay('2026-10-29T18:30:00.000Z');
    expect(result.particulars.repay_date).toBe('2026-10-30');
    expect(result.particulars.tenure_days).toBe('23');
    expect(result.particulars.interest_amount).toBe('2300');
    expect(result.particulars.repay_amount).toBe('12300');
    expect(result.particulars.net_disb_amount).toBe('8820');
    expect(result.particulars.total_admin_fee).toBe('1180');
  });

  test('salary credited at IST midnight stays on the 30th', () => {
    const asOf = new Date('2026-10-07T06:24:00.000Z');
    const features = aaSalaryFeatures({
      available: true,
      companyName: 'ACME PRIVATE LIMITED',
      asOf,
      salaryTransactions: [
        { amount: 50000, date: '2026-08-29T18:30:00.000Z', narration: 'SALARY NEFT' },
        { amount: 50000, date: '2026-09-29T18:30:00.000Z', narration: 'SALARY NEFT' },
      ],
    });
    expect(features.salary_day_of_month).toBe(30);
    expect(features.predicted_next_salary_date).toBe('2026-10-30');
    expect(diffDays(indiaCivilDate(asOf), features.predicted_next_salary_date)).toBe(23);
  });

  test('same CAM numbers when the process timezone is UTC', () => {
    const script = `
      const { calculateCam } = require(${JSON.stringify(path.join(__dirname, '../modules/admin/services/cam/camCalculationEngine.js'))});
      const { resolveCamPolicy } = require(${JSON.stringify(path.join(__dirname, '../modules/admin/config/camPolicyDefaults.js'))});
      const { calendarDaysBetween } = require(${JSON.stringify(path.join(__dirname, '../utils/date/indiaCalendar.js'))});
      const policy = resolveCamPolicy({
        product: { max_amount: 50000, default_interest_rate_daily: 1.0 },
        fees: { process_fee: 10.0 },
        particulars: {},
      });
      const days = calendarDaysBetween('2026-10-07', '2026-10-29T18:30:00.000Z');
      const result = calculateCam({
        loan_applied: '10000',
        loan_recommended: '10000',
        loan_recommended_override: 'YES',
        roi_pct: '1',
        admin_fee_pct: '10',
        gst_pct: '18',
        disbursal_date: '2026-10-07',
        repay_date: '2026-10-29T18:30:00.000Z',
      }, policy, { honorRecommendedOverride: true });
      const out = {
        days,
        tenure: result.particulars.tenure_days,
        interest: result.particulars.interest_amount,
        repay: result.particulars.repay_amount,
        net: result.particulars.net_disb_amount,
        repayDate: result.particulars.repay_date,
      };
      if (out.days !== 23 || out.tenure !== '23' || out.interest !== '2300' || out.repay !== '12300' || out.net !== '8820' || out.repayDate !== '2026-10-30') {
        console.error(JSON.stringify(out));
        process.exit(1);
      }
    `;
    execFileSync(process.execPath, ['-e', script], {
      env: { ...process.env, TZ: 'UTC' },
      cwd: path.join(__dirname, '..'),
      stdio: 'pipe',
    });
  });
});

describe('customer repayment dates never land on Sunday', () => {
  test('Sunday shifts to Monday; other weekdays stay', () => {
    // 2026-11-01 is Sunday
    expect(weekdayIndia('2026-11-01')).toBe(0);
    expect(ensureNotSunday('2026-11-01')).toBe('2026-11-02');
    // Saturday
    expect(weekdayIndia('2026-10-31')).toBe(6);
    expect(ensureNotSunday('2026-10-31')).toBe('2026-10-31');
    // Monday
    expect(ensureNotSunday('2026-11-02')).toBe('2026-11-02');
  });

  test('addCalendarDays then ensureNotSunday moves off Sunday', () => {
    // 2026-10-25 + 7 days = 2026-11-01 (Sunday) → Monday
    expect(ensureNotSunday(addCalendarDays('2026-10-25', 7))).toBe('2026-11-02');
  });
});

describe('reloan terms from a payday decision', () => {
  test('uses the sanction limit and clamps tenure into the submit range', () => {
    const terms = termsFromDecision(
      {
        outcome: 'APPROVE',
        sanction_limit: '10000.00',
        tenure_days: 23,
        roi_per_day_pct: 1,
        processing_fee_pct: 10,
      },
      'personal'
    );
    expect(terms.principalAmount).toBe(10000);
    expect(terms.tenureDays).toBe(23);
    expect(terms.roi).toBe(1);
    expect(terms.purpose).toBe('personal');
    expect(terms.selectedRepaymentDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  test('a decline is not submitted for first-time applicant', () => {
    expect(() =>
      termsFromDecision(
        { outcome: 'DECLINE', sanction_limit: '10000.00', tenure_days: 23, reason_codes: [{ code: 'R_BAND_E' }] },
        'personal'
      )
    ).toThrow(/declined/i);
  });

  test('a clean on-time repeat borrower is approved even if external bureau shows write-off or delinquency', () => {
    const terms = termsFromDecision(
      {
        outcome: 'DECLINE',
        sanction_limit: '15000.00',
        tenure_days: 30,
        roi_per_day_pct: 1,
        processing_fee_pct: 10,
        reason_codes: [{ code: 'R_WRITE_OFF' }, { code: 'R_SEVERE_DELINQUENCY' }],
      },
      'personal',
      {
        cleanOnTimeRepeat: true,
        previousLoan: { principal_amount: 10000, tenure_days: 30, purpose: 'medical' },
      }
    );

    expect(terms.principalAmount).toBe(15000);
    expect(terms.tenureDays).toBe(30);
    expect(terms.roi).toBe(1);
    expect(terms.purpose).toBe('personal');
    expect(terms.waivedReasons).toEqual(['R_WRITE_OFF', 'R_SEVERE_DELINQUENCY']);
  });
});
