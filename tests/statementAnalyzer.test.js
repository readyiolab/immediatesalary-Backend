/**
 * Fast bank statement lender analyzer — narration + registry matching.
 */
const {
  parseNarration,
  analyzeBankTransactions,
  attachLenderAnalysisToAaReport,
  toAnalyzerTransactions,
  classifyVpa,
} = require('../services/bank/statement-analyzer');
const { assessAaCleanliness } = require('../modules/credit-decision/utils/decisionHelpers');

describe('classifyVpa', () => {
  test('classifies mobile, masked, and business handles', () => {
    expect(classifyVpa('9876543210@ybl')).toMatchObject({
      vpa_type: 'MOBILE_BASED',
      payee_mobile: '9876543210',
    });
    expect(classifyVpa('paytm-9876543210@paytm')).toMatchObject({
      vpa_type: 'MOBILE_BASED',
      payee_mobile: '9876543210',
    });
    expect(classifyVpa('XXtadd@axisban')).toMatchObject({ vpa_type: 'MASKED' });
    expect(classifyVpa('acolytefinserv@icici')).toMatchObject({
      vpa_type: 'BUSINESS_HANDLE',
      payee_mobile: '',
      vpa_handle: 'icici',
    });
    expect(classifyVpa('finagle@okhdfcbank')).toMatchObject({
      vpa_type: 'BUSINESS_HANDLE',
      payee_vpa: 'finagle@okhdfcbank',
    });
    expect(classifyVpa('')).toMatchObject({ vpa_type: 'NONE' });
  });

  test('rejects bank IFSC codes masquerading as VPA', () => {
    expect(classifyVpa('KKBK')).toMatchObject({ vpa_type: 'NONE', payee_vpa: '' });
    expect(classifyVpa('YESB')).toMatchObject({ vpa_type: 'NONE', payee_vpa: '' });
    expect(classifyVpa('INDB')).toMatchObject({ vpa_type: 'NONE', payee_vpa: '' });
    expect(classifyVpa('NESF')).toMatchObject({ vpa_type: 'NONE', payee_vpa: '' });
    expect(classifyVpa('KKBK0001234')).toMatchObject({ vpa_type: 'NONE', payee_vpa: '' });
  });
});

describe('statement-analyzer narration', () => {
  test('parses UPI narration', () => {
    const p = parseNarration('UPI/BAJAJ FIN/bajaj@icici/NO REMARK/ICICI/123456');
    expect(p.channel).toBe('UPI');
    expect(p.counterparty_raw).toMatch(/BAJAJ/i);
  });

  test('parses AD~ Bajaj auto-debit', () => {
    const p = parseNarration('AD~1Of Bnk BFLo~03NOV26~119550');
    expect(p.channel).toMatch(/Auto-debit/i);
    expect(p.counterparty_raw).toMatch(/BFLo|Bnk/i);
  });

  test('parses ECS return', () => {
    const p = parseNarration('ECSRTN12345');
    expect(p.channel).toMatch(/ECS/i);
  });
});

describe('statement-analyzer analyzeBankTransactions', () => {
  const txns = [
    {
      date: '2026-10-01',
      amount: 25000,
      narration: 'UPI/BAJAJ FINANCE/bajaj@icici/LOAN DISB/ICICI/111',
    },
    {
      date: '2026-10-15',
      amount: -5200,
      narration: 'ACH/RAZORPAYSOFTWARE/UMRN123/BAJA',
    },
    {
      date: '2026-10-20',
      amount: -35,
      narration: 'ECSRTN999',
    },
    {
      date: '2026-11-01',
      amount: 18000,
      narration: 'INF/INFT/998877/DISBURSAL/NAMAN FINLEASE',
    },
  ];

  test('adapts type1 shapes and detects lenders / ECS', () => {
    const adapted = toAnalyzerTransactions(txns);
    expect(adapted).toHaveLength(4);
    expect(adapted[0]).toMatchObject({ Date: '2026-10-01', Amount: 25000 });

    const result = analyzeBankTransactions(txns, 'MAYANK DHAKA');
    expect(result).toBeTruthy();
    expect(result.summary.txn_count).toBe(4);
    expect(result.summary.ecs_return_charges).toBeGreaterThanOrEqual(1);
    expect(result.summary.lenders_detected).toBeGreaterThanOrEqual(1);
    expect(result.lenders.some((l) => /Bajaj|Naman/i.test(l.lender))).toBe(true);
    expect(result.sample_rows?.length).toBeGreaterThan(0);
    expect(result.sample_rows[0]).not.toHaveProperty('Narration'); // enriched rows use raw_narration
  });

  test('omit sample rows when includeRows false but still ships loan_events', () => {
    const result = analyzeBankTransactions(txns, '', { includeRows: false });
    expect(result.sample_rows).toBeUndefined();
    expect(result.summary).toBeTruthy();
    expect(result.loan_events?.length).toBeGreaterThan(0);
    expect(result.plain_summary?.length).toBeGreaterThan(0);
  });

  test('loan_events have date credit/debit and plain_summary is staff-readable', () => {
    const result = analyzeBankTransactions(txns, 'MAYANK DHAKA', { includeRows: false });
    expect(result.plain_summary.some((l) => /lender|loan|bounce/i.test(l))).toBe(true);
    expect(result.lenders_with_disbursal.length).toBeGreaterThan(0);
    const disb = result.loan_events.find((e) => e.event === 'DISBURSAL' || e.credit > 0);
    expect(disb).toBeTruthy();
    expect(disb.date).toMatch(/^\d{4}-\d{2}-\d{2}/);
    expect(disb.what).toBeTruthy();
    expect(disb.credit == null || disb.credit > 0).toBe(true);
    expect(disb).toHaveProperty('vpa_type');
    const bounce = result.loan_events.find((e) => e.event === 'ECS_RETURN_CHARGE');
    expect(bounce?.debit).toBeGreaterThan(0);
    expect(bounce?.credit).toBeNull();
  });

  test('two-pass VPA learning attaches lender when name is truncated but UPI matches', () => {
    // VPA must NOT contain registry tokens (e.g. ACOLYTE) or pass-1 name match already wins.
    const sharedVpa = 'xyzlenderpay@ybl';
    const vpaTxns = [
      {
        date: '2026-11-01',
        amount: 25000,
        narration: `UPI/ACOLYTE FINSERV/${sharedVpa}/LOAN DISB/ICICI/111`,
      },
      {
        date: '2026-11-02',
        amount: 18500,
        narration: `UPI/SHORT NAME/${sharedVpa}/LOAN CR/ICICI/222`,
      },
    ];
    const result = analyzeBankTransactions(vpaTxns, '', { includeRows: true });
    expect(result.vpa_summary.business).toBeGreaterThanOrEqual(2);
    const learned = (result.sample_rows || []).find(
      (r) => r.lender_basis === 'vpa-learned' && /Acolyte/i.test(r.lender || '')
    );
    expect(learned).toBeTruthy();
    expect(learned.payee_vpa.toLowerCase()).toContain('xyzlenderpay');
    const acolyte = result.lenders.find((l) => /Acolyte/i.test(l.lender));
    expect(acolyte?.vpas?.some((v) => /xyzlenderpay/i.test(v))).toBe(true);
    expect(acolyte?.disbursals).toBe(2);
  });

  test('bank-code UPI slot is not a VPA; falls back to lender learned handle', () => {
    const sharedVpa = 'finaglepay@okhdfcbank';
    const tx = [
      {
        date: '2026-11-10',
        amount: -1000,
        narration: `UPI/BAJAJ FINANCE/${sharedVpa}/REPAY/ICICI/1`,
      },
      {
        date: '2026-11-11',
        amount: -500,
        narration: 'UPI/BAJAJ FINANCE/KKBK/REPAY/KKBK/2',
      },
    ];
    const result = analyzeBankTransactions(tx, '', { includeRows: true });
    const bankSlot = (result.sample_rows || []).find((r) => /KKBK/.test(r.raw_narration || ''));
    expect(bankSlot).toBeTruthy();
    expect(bankSlot.payee_vpa.toLowerCase()).toContain('finaglepay');
    expect(bankSlot.vpa_type).toBe('BUSINESS_HANDLE');
    const evt = result.loan_events.find((e) => e.date === '2026-11-11');
    expect(evt?.payee_vpa?.toLowerCase()).toContain('finaglepay');
  });

  test('attachLenderAnalysisToAaReport merges flags', () => {
    const aaReport = {
      bounce_count: 0,
      flagged_categories_found: [],
      ui: { recent_transactions: txns },
    };
    attachLenderAnalysisToAaReport(aaReport, 'Test User');
    expect(aaReport.lender_analysis?.summary?.txn_count).toBe(4);
    expect(aaReport.lender_analysis?.loan_events?.length).toBeGreaterThan(0);
    expect(aaReport.flagged_categories_found).toEqual(
      expect.arrayContaining(['ecs_return'])
    );
  });
});

describe('assessAaCleanliness lender stacking / ECS', () => {
  test('marks dirty when ecs_return_charges exceed threshold', () => {
    const { cleanliness, reason } = assessAaCleanliness(
      {
        bounce_count: 0,
        negative_balance_days: 0,
        avg_balance: 10000,
        salary_credit_consistency_pct: 90,
        flagged_categories_found: [],
        lender_analysis: {
          summary: { ecs_return_charges: 5, distinct_lenders_disbursing_30d: 1 },
        },
      },
      { aa_rules: { max_ecs_return_charges: 2 } }
    );
    expect(cleanliness).toBe('dirty');
    expect(reason).toMatch(/ecs_return_charges/);
  });

  test('marks borderline on lender stacking 30d', () => {
    const { cleanliness, reason } = assessAaCleanliness(
      {
        bounce_count: 0,
        negative_balance_days: 0,
        avg_balance: 10000,
        salary_credit_consistency_pct: 90,
        flagged_categories_found: [],
        lender_analysis: {
          summary: { ecs_return_charges: 0, distinct_lenders_disbursing_30d: 4 },
        },
      },
      { aa_rules: { max_distinct_lenders_disbursing_30d: 3 } }
    );
    expect(cleanliness).toBe('borderline');
    expect(reason).toMatch(/lender stacking/i);
  });
});
