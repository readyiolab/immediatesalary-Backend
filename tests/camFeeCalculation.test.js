const { resolveCamPolicy, sumActiveFeePct } = require('../modules/admin/config/camPolicyDefaults');
const { calculateCam } = require('../modules/admin/services/cam/camCalculationEngine');

describe('CAM single 10% Platform Fee (process_fee) alignment with disbursement', () => {
  const defaultProductFees = {
    process_fee: 10.0,
  };

  test('sumActiveFeePct resolves single process_fee to 10.0%', () => {
    expect(sumActiveFeePct(defaultProductFees)).toBe(10.0);
  });

  test('sumActiveFeePct still resolves legacy multi-line fees to 10.0%', () => {
    expect(
      sumActiveFeePct({
        process_fee: 7.0,
        platform_fee: 2.0,
        verification_charges: 0.5,
        convenience_charges: 0.5,
      })
    ).toBe(10.0);
  });

  test('resolveCamPolicy resolves admin_fee_pct as 10% from process_fee only', () => {
    const policy = resolveCamPolicy({
      product: { max_amount: 50000, default_interest_rate_daily: 1.0 },
      fees: defaultProductFees,
      particulars: {},
    });
    expect(policy.admin_fee_pct).toBe(10.0);
    expect(policy.gst_pct).toBe(18);
  });

  test('calculateCam computes exact matching disbursement numbers for 10% PF case', () => {
    const policy = resolveCamPolicy({
      product: { max_amount: 50000, default_interest_rate_daily: 1.0 },
      fees: defaultProductFees,
      particulars: {},
    });

    const particulars = {
      salary_credit_amount_1: '60000',
      salary_credit_amount_2: '60000',
      salary_credit_amount_3: '60000',
      loan_applied: '30000',
      loan_recommended: '30000',
      tenure_days: '32',
      roi_pct: '1',
      admin_fee_pct: String(policy.admin_fee_pct), // 10%
      gst_pct: '18',
    };

    const result = calculateCam(particulars, policy);

    // Recommended amount
    expect(result.particulars.loan_recommended).toBe('30000');
    // Platform Fee / PF (10% of 30,000 = 3,000)
    expect(result.particulars.admin_fee_amount).toBe('3000');
    // GST (18% of 3,000 = 540)
    expect(result.particulars.gst_amount).toBe('540');
    // Total Platform Fee / Deduction (3,000 + 540 = 3,540)
    expect(result.particulars.total_admin_fee).toBe('3540');
    expect(result.particulars.net_admin_fee).toBe('3540');
    // Net Disbursal (30,000 - 3,540 = 26,460)
    expect(result.particulars.net_disb_amount).toBe('26460');
    // Interest (30,000 * 1% * 32 = 9,600)
    expect(result.particulars.interest_amount).toBe('9600');
    // Repayment Amount (30,000 + 9,600 = 39,600)
    expect(result.particulars.repay_amount).toBe('39600');
  });

  test('amount maps without satellite fee codes still resolve to 10%', () => {
    expect(sumActiveFeePct({ process_fee: 10 })).toBe(10);
    expect(sumActiveFeePct({ process_fee: 10, platform_fee: 0 })).toBe(10);
    const policy = resolveCamPolicy({
      product: { max_amount: 50000, default_interest_rate_daily: 1.0 },
      fees: { process_fee: 10 },
      particulars: {},
    });
    expect(policy.admin_fee_pct).toBe(10);
  });

  test('sumActiveFeePct ignores bank fee_breakdown rupee amounts (does not poison CAM)', () => {
    const amountBlob = {
      processingFee: 1000,
      gst: 180,
      totalFees: 1180,
      totalDeductible: 1180,
      netDisbursedAmount: 8820,
      totalInterest: 3200,
      totalRepayable: 13200,
      tenorDays: 32,
      principal: 10000,
    };
    expect(sumActiveFeePct(amountBlob)).toBeNull();
  });

  test('resolveCamPolicy falls back to 10% when only amount fee_breakdown is provided', () => {
    const amountBlob = {
      processingFee: 28413,
      gst: 180,
      totalFees: 30000,
      netDisbursedAmount: -20000,
      totalRepayable: 13200,
      tenorDays: 32,
    };
    const policy = resolveCamPolicy({
      product: { max_amount: 50000, default_interest_rate_daily: 1.0 },
      fees: amountBlob,
      particulars: {},
    });
    expect(policy.admin_fee_pct).toBe(10);
  });

  test('calculateCam net disb stays positive when fees object is amount blob', () => {
    const amountBlob = {
      processingFee: 1000,
      gst: 5114,
      totalFees: 28413,
      totalDeductible: 28413,
      netDisbursedAmount: -18413,
      totalInterest: 3200,
      totalRepayable: 13200,
      tenorDays: 32,
    };
    const policy = resolveCamPolicy({
      product: { max_amount: 50000, default_interest_rate_daily: 1.0 },
      fees: amountBlob,
      particulars: {},
    });
    expect(policy.admin_fee_pct).toBe(10);

    const result = calculateCam(
      {
        salary_credit_amount_1: '60000',
        salary_credit_amount_2: '60000',
        salary_credit_amount_3: '60000',
        loan_applied: '10000',
        loan_recommended: '10000',
        tenure_days: '32',
        roi_pct: '1',
        gst_pct: '18',
      },
      policy
    );

    expect(Number(result.particulars.admin_fee_pct)).toBe(10);
    expect(Number(result.particulars.net_disb_amount)).toBeGreaterThan(0);
    expect(result.particulars.net_disb_amount).toBe('8820');
    expect(result.particulars.repay_amount).toBe('13200');
  });
});

describe('CAM tenure override / repay derivation', () => {
  const policy = resolveCamPolicy({
    product: { max_amount: 50000, default_interest_rate_daily: 1.0 },
    fees: { process_fee: 10.0 },
    particulars: {},
  });

  const baseParts = {
    salary_credit_amount_1: '60000',
    salary_credit_amount_2: '60000',
    salary_credit_amount_3: '60000',
    loan_applied: '30000',
    loan_recommended: '30000',
    loan_recommended_override: 'YES',
    roi_pct: '1',
    admin_fee_pct: '10',
    gst_pct: '18',
  };

  test('auto tenure from disbursal and repay dates', () => {
    const result = calculateCam(
      {
        ...baseParts,
        disbursal_date: '2026-01-01',
        repay_date: '2026-02-02',
        tenure_days: '999',
      },
      policy
    );
    expect(result.particulars.tenure_days).toBe('32');
    expect(result.calc_audit.fields.tenure_days.rule).toBe('tenure_days');
  });

  test('manual tenure override derives repay date from disbursal + tenure', () => {
    const result = calculateCam(
      {
        ...baseParts,
        disbursal_date: '2026-01-01',
        repay_date: '2026-01-10',
        tenure_days: '45',
        tenure_days_override: 'YES',
      },
      policy
    );
    expect(result.particulars.tenure_days).toBe('45');
    expect(result.particulars.repay_date).toBe('2026-02-15');
    expect(result.calc_audit.fields.tenure_days.rule).toBe('tenure_days_override');
    // Interest uses overridden tenure: 30000 * 1% * 45
    expect(result.particulars.interest_amount).toBe('13500');
    expect(result.particulars.repay_amount).toBe('43500');
  });

  test('manual repay with tenure override syncs tenure from date gap', () => {
    const result = calculateCam(
      {
        ...baseParts,
        disbursal_date: '2026-01-01',
        repay_date: '2026-01-31',
        tenure_days: '45',
        tenure_days_override: 'YES',
        repay_date_override: 'YES',
      },
      policy
    );
    expect(result.particulars.repay_date).toBe('2026-01-31');
    expect(result.particulars.tenure_days).toBe('30');
    expect(result.particulars.interest_amount).toBe('9000');
  });

  test('clearing tenure override restores calendar-day tenure', () => {
    const result = calculateCam(
      {
        ...baseParts,
        disbursal_date: '2026-03-01',
        repay_date: '2026-03-21',
        tenure_days: '99',
        tenure_days_override: '',
      },
      policy
    );
    expect(result.particulars.tenure_days).toBe('20');
  });
});
