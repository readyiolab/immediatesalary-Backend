const { run } = require('../../modules/underwriting/engine');
const { assertSafe } = require('../../modules/underwriting/engine/ruleEvaluator');
const { maskObject } = require('../../modules/underwriting/engine/trace');
const { capSalaryPct, toPaise, floorToStep, toDecimalString } = require('../../modules/underwriting/engine/money');

const CUTOFFS = { A: 110, B: 80, C: 50, D: 20 };

function policy(band, extra = {}) {
  return {
    band,
    employment_type: 'salaried',
    pct_of_salary: 0.4,
    max_total_obligation_pct: 0.8,
    product_max: 50000,
    product_min: 2000,
    min_ticket: 2000,
    max_ticket: 50000,
    limit_step: 500,
    daily_interest_pct: 0.8,
    processing_fee_pct: 10,
    balance_multiplier: null,
    ntc_cap: null,
    aa_max_age_days: 15,
    bureau_max_age_days: 30,
    min_tenure_days: 5,
    max_tenure_days: 45,
    fee_in_burden: true,
    params: {
      haircut_table: [{ min_regularity: 0, min_months: 0, multiplier: 1 }],
    },
    ...extra,
  };
}

function pack(values) {
  const availability = {};
  Object.keys(values).forEach((key) => {
    availability[key] = values[key] == null ? 'unavailable' : 'mapped';
  });
  return { features: values, availability };
}

function base(overrides = {}) {
  return {
    age: 30,
    requested_amount: 10000,
    employment_type: 'salaried',
    disbursal_date: '2026-10-06',
    predicted_next_salary_date: '2026-10-20',
    pincode_serviceable: 1,
    fraud_hit: 0,
    duplicate_hit: 0,
    bureau_failed: 0,
    bureau_available: 1,
    bureau_age_days: 1,
    aa_failed: 0,
    aa_available: 1,
    aa_age_days: 1,
    salary_credit_amt: 40000,
    salary_regularity_score: 90,
    salary_months_detected: 6,
    salary_variance_pct: 5,
    is_ntc: 0,
    bureau_score: 780,
    enquiries_30d: 1,
    bounce_count_3m: 0,
    max_dpd_internal: 0,
    completed_loans: 4,
    write_off_flag: 0,
    dpd_90_24m: 0,
    total_obligation_emi: 0,
    aa_monthly_loan_debits: 0,
    ...overrides,
  };
}

function scoreRule(points) {
  return {
    stage: 'score',
    code: `S_${points}`,
    logic_json: { '==': [1, 1] },
    points,
    priority: 1,
    is_active: true,
  };
}

const LADDER = [{ completed_loans: 0, max_limit: 50000, is_open_ended: true }];

function decide(values, rules, policyRows = [policy('A'), policy('B'), policy('C'), policy('D')]) {
  const packed = pack(values);
  return run({
    features: packed.features,
    availability: packed.availability,
    rules,
    bandCutoffs: CUTOFFS,
    policyRows,
    ladderRows: LADDER,
  });
}

describe('payday underwriting engine', () => {
  test('golden approve uses salary cap as the binding constraint', () => {
    const salaryCap = floorToStep(
      capSalaryPct(toPaise(40000), 0.4, 10, true),
      toPaise(500)
    );
    expect(toDecimalString(salaryCap)).toBe('14500.00');

    const result = decide(base(), [scoreRule(125)]);
    expect(result.outcome).toBe('APPROVE');
    expect(result.band).toBe('A');
    expect(result.sanction_limit).toBe('14500.00');
    expect(result.binding_constraint).toBe('SALARY_PCT');
    expect(result.tenure_days).toBe(14);
    expect(result.nmi).toBe('40000.00');
  });

  test('requested amount above the limit is a reduced approval', () => {
    const result = decide(base({ requested_amount: 20000 }), [scoreRule(125)]);
    expect(result.outcome).toBe('APPROVE_REDUCED');
    expect(result.sanction_limit).toBe('14500.00');
    expect(result.binding_constraint).toBe('SALARY_PCT');
  });

  test('score exactly on a cutoff stays in the higher band', () => {
    expect(decide(base(), [scoreRule(110)]).band).toBe('A');
    expect(decide(base(), [scoreRule(109)]).band).toBe('B');
    expect(decide(base(), [scoreRule(80)]).band).toBe('B');
    expect(decide(base(), [scoreRule(20)]).outcome).toBe('REFER');
    expect(decide(base(), [scoreRule(20)]).reason_codes.map((row) => row.code)).toContain('R_BAND_D');
    expect(decide(base(), [scoreRule(19)]).outcome).toBe('DECLINE');
    expect(decide(base(), [scoreRule(19)]).reason_codes.map((row) => row.code)).toContain('R_BAND_E');
  });

  test('obligation room exactly at the minimum ticket is approved', () => {
    const rows = [policy('A', {
      pct_of_salary: 1,
      fee_in_burden: false,
      max_total_obligation_pct: 0.5,
    })];
    const result = decide(base({
      salary_credit_amt: 10000,
      requested_amount: 2000,
      total_obligation_emi: 3000,
    }), [scoreRule(110)], rows);
    expect(result.nmi).toBe('10000.00');
    expect(result.sanction_limit).toBe('2000.00');
    expect(result.binding_constraint).toBe('OBLIGATION');
    expect(result.outcome).toBe('APPROVE');
  });

  test('obligation that consumes the whole cap declines for capacity', () => {
    const rows = [policy('A', {
      pct_of_salary: 1,
      fee_in_burden: false,
      max_total_obligation_pct: 0.5,
    })];
    const result = decide(base({
      salary_credit_amt: 10000,
      total_obligation_emi: 5000,
    }), [scoreRule(110)], rows);
    expect(result.sanction_limit).toBe('0.00');
    expect(result.binding_constraint).toBe('OBLIGATION');
    expect(result.outcome).toBe('DECLINE');
    expect(result.reason_codes.map((row) => row.code)).toContain('R_INSUFFICIENT_CAPACITY');
  });

  test('new-to-credit limit is capped and a high ticket is referred', () => {
    const rows = [policy('A', { ntc_cap: 5000, pct_of_salary: 1, fee_in_burden: false })];
    const capped = decide(base({
      is_ntc: 1,
      requested_amount: 4000,
      salary_credit_amt: 40000,
    }), [scoreRule(110)], rows);
    expect(capped.sanction_limit).toBe('5000.00');
    expect(capped.binding_constraint).toBe('NTC');
    expect(capped.outcome).toBe('APPROVE');

    const referred = decide(base({
      is_ntc: 1,
      requested_amount: 15000,
    }), [
      scoreRule(110),
      {
        stage: 'refer',
        code: 'RUL_NTC_TICKET',
        logic_json: { and: [{ '==': [{ var: 'is_ntc' }, 1] }, { '>': [{ var: 'requested_amount' }, 10000] }] },
        reason_code: 'R_NTC_HIGH_TICKET',
        priority: 51,
        is_active: true,
      },
    ], rows);
    expect(referred.outcome).toBe('REFER');
    expect(referred.reason_codes.map((row) => row.code)).toContain('R_NTC_HIGH_TICKET');
  });

  test('bureau failure refers and does not decline on a low score', () => {
    const values = base({ bureau_failed: 1, bureau_available: 0 });
    delete values.bureau_score;
    delete values.write_off_flag;
    const result = decide(values, []);
    expect(result.score).toBe(0);
    expect(result.band).toBe('E');
    expect(result.outcome).toBe('REFER');
    expect(result.reason_codes.map((row) => row.code)).toContain('R_BUREAU_UNAVAILABLE');
    expect(result.reason_codes.map((row) => row.code)).not.toContain('R_BAND_E');
  });

  test('stale account-aggregator data refers', () => {
    const result = decide(base({ aa_age_days: 40 }), [scoreRule(120)]);
    expect(result.outcome).toBe('REFER');
    expect(result.reason_codes.map((row) => row.code)).toContain('R_AA_STALE');
  });

  test('fraud still declines when the bureau is unavailable', () => {
    const values = base({ bureau_failed: 1, fraud_hit: 1 });
    delete values.bureau_score;
    const result = decide(values, [{
      stage: 'knockout',
      code: 'K_FRAUD',
      logic_json: { '==': [{ var: 'fraud_hit' }, 1] },
      reason_code: 'R_FRAUD',
      priority: 30,
      is_active: true,
    }]);
    expect(result.outcome).toBe('DECLINE');
    expect(result.reason_codes[0].code).toBe('R_FRAUD');
  });

  test('rejects rule operators outside the allow list', () => {
    expect(() => assertSafe({ eval: [1] })).toThrow(/not allowed/);
  });

  test('masks identity values in traces', () => {
    expect(maskObject({ pancard: 'ABCDE1234F', score: 10 }).pancard).toBe('[masked]');
    expect(maskObject({ note: 'seen ABCDE1234F today' }).note).not.toContain('ABCDE1234F');
  });
});
