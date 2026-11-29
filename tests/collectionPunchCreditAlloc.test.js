const loanClosureService = require('../modules/loan/services/closure/loanClosureService');
const db = require('../config/database');

jest.mock('../config/database');
jest.mock('../modules/loan/services/closure/loanClosureService', () => ({
  tryCloseLoanIfFullyPaid: jest.fn(async () => ({ closed: true })),
}));
jest.mock('../modules/loan/services/repayment/partPaymentService', () => ({
  allocatePartPaymentToRepayments: jest.fn(async () => ({ allocated: 500, unallocated: 0 })),
}));
jest.mock('../modules/collection/services/collectionService', () => ({
  getLoanSettlementDetails: jest.fn(async () => ({
    totalOutstanding: 10500,
    principalOutstanding: 10000,
    penaltyOutstanding: 500,
  })),
  calculatePenalty: jest.fn(() => 500),
  recordSettlementPayment: jest.fn(async () => ({ success: true, message: 'Settlement recorded' })),
  resolvePendingPtpsForLoan: jest.fn(async () => ({ resolved: 0 })),
}));
jest.mock('../services/finance/ledgerService', () => ({
  postBalancedEntry: jest.fn(async () => ({ id: 99 })),
}));
jest.mock('../services/audit/eventService', () => ({ recordEvent: jest.fn(async () => true) }));
jest.mock('../middleware/cacheMiddleware', () => ({ clearCache: jest.fn(async () => true) }));
jest.mock('../modules/collection/services/penaltyWaiverService', () => ({
  getApprovedWaiver: jest.fn(async () => null),
  applyPenaltyWaiverPayment: jest.fn(async () => ({ closed: false })),
}));
jest.mock('../modules/collection/services/collectionPaymentPolicy', () => {
  const actual = jest.requireActual('../modules/collection/services/collectionPaymentPolicy');
  return {
    ...actual,
    getCollectionPaymentPolicy: jest.fn(async () => ({
      softBackdateDays: 30,
      hardBackdateDays: 365,
      managerApproveMaxAmount: 500000,
      managerApproveMaxBackdateDays: 30,
    })),
    adminHasPaymentDatesBlocked: jest.fn(async () => false),
    clearCollectionPaymentPolicyCache: jest.fn(),
  };
});
jest.mock('../modules/admin/services/roles/permissionService', () => ({
  permissionService: {
    getEffectivePermissionsForAdmin: jest.fn(async () => ({ permissions: [] })),
  },
}));

const collectionPunchService = require('../modules/collection/services/collectionPunchService');
const { getDbDate } = require('../utils/common/helpers');

function basePunch(overrides = {}) {
  return {
    id: 1,
    loan_application_id: 50,
    repayment_id: 7,
    reference_amount: 10500,
    collected_amount: 10500,
    reference_no: 'UTR123456',
    payment_mode: 'UPI',
    collection_type: 'full_payment',
    collection_date: '2026-03-01',
    proof_url: 'https://cdn.example/proof.jpg',
    settlement_request_id: null,
    remarks: null,
    status: 'pending_approval',
    user_id: 12,
    amount: 10000,
    penalty_component: 500,
    ...overrides,
  };
}

describe('collectionPunchService approve flow', () => {
  function mockApproveQueries(punch) {
    db.query = jest.fn(async (sql) => {
      const text = String(sql);
      if (text.includes('JOIN') && text.includes('tbl_repayments') && text.includes('pending_approval')) {
        return punch;
      }
      if (text.includes('Approve earlier') || (text.includes('pending_approval') && text.includes('requested_at'))) {
        return null;
      }
      if (text.includes('tbl_part_payments')) {
        return null;
      }
      return null;
    });
    db.queryAll = jest.fn(async () => []);
  }

  beforeEach(() => {
    jest.clearAllMocks();
    const connection = {
      execute: jest.fn(async () => [{ insertId: 22 }, { affectedRows: 1 }]),
    };
    mockApproveQueries(basePunch({ collection_date: getDbDate() }));
    db.update = jest.fn(async () => ({ affectedRows: 1 }));
    db.beginTransaction = jest.fn(async () => connection);
    db.commit = jest.fn(async () => true);
    db.rollback = jest.fn(async () => true);
  });

  test('approvePunch closes loan after full payment approval', async () => {
    const result = await collectionPunchService.approvePunch(1, 5, { isElevatedChecker: true });

    expect(result.status).toBe('approved');
    expect(result.collectionType).toBe('full_payment');
    expect(loanClosureService.tryCloseLoanIfFullyPaid).toHaveBeenCalledWith(
      50,
      expect.objectContaining({ remarkLine: expect.any(String) })
    );
    expect(db.commit).toHaveBeenCalled();
  });

  test('approvePunch books unaccrued late charge so full payment ledger balances', async () => {
    const ledgerService = require('../services/finance/ledgerService');
    const connection = {
      execute: jest.fn(async () => [{ affectedRows: 1 }]),
    };
    db.beginTransaction = jest.fn(async () => connection);
    mockApproveQueries(basePunch({
      collected_amount: 40392,
      reference_amount: 39600,
      amount: 39600,
      penalty_component: 0,
      collection_date: getDbDate(),
    }));

    await collectionPunchService.approvePunch(1, 5, { isElevatedChecker: true });

    const { postings } = ledgerService.postBalancedEntry.mock.calls[0][0];
    const debit = postings.reduce((s, p) => s + (p.debit || 0), 0);
    const credit = postings.reduce((s, p) => s + (p.credit || 0), 0);
    expect(debit).toBe(40392);
    expect(credit).toBe(40392);
    expect(postings).toEqual(expect.arrayContaining([
      expect.objectContaining({ accountName: 'Loan_Receivable', credit: 39600 }),
      expect.objectContaining({ accountName: 'Interest_Income', credit: 792 }),
    ]));
    expect(postings.some((p) => p.accountName === 'Interest_Receivable')).toBe(false);

    const repaymentUpdate = connection.execute.mock.calls.find((call) =>
      String(call[0]).includes("status = 'paid'") && String(call[0]).includes('penalty_component = ?')
    );
    expect(repaymentUpdate[1][3]).toBe(792);
  });

  test('approvePunch honors a due-date payment recorded after penalty accrued', async () => {
    const ledgerService = require('../services/finance/ledgerService');
    const connection = {
      execute: jest.fn(async () => [{ affectedRows: 1 }]),
    };
    db.beginTransaction = jest.fn(async () => connection);
    mockApproveQueries(basePunch({
      collection_date: '2026-02-01',
      due_date: '2026-02-01',
      collected_amount: 10000,
      amount: 10000,
      penalty_component: 500,
    }));

    await collectionPunchService.approvePunch(1, 5, { isElevatedChecker: true });

    const repaymentUpdate = connection.execute.mock.calls.find((call) =>
      String(call[0]).includes("status = 'paid'") && String(call[0]).includes('penalty_component = ?')
    );
    expect(repaymentUpdate[1][0]).toBe('2026-02-01 00:00:00');
    expect(repaymentUpdate[1][1]).toBe('2026-02-01');
    expect(repaymentUpdate[1][3]).toBe(0);
    const { postings } = ledgerService.postBalancedEntry.mock.calls[0][0];
    expect(postings.some((posting) => posting.accountName === 'Interest_Receivable')).toBe(false);
    expect(postings.some((posting) => posting.accountName === 'Interest_Income')).toBe(false);
  });

  test('approvePunch routes part_payment through part allocation', async () => {
    mockApproveQueries(basePunch({
      collection_type: 'part_payment',
      collected_amount: 2000,
      collection_date: getDbDate(),
    }));

    const result = await collectionPunchService.approvePunch(1, 5, { isElevatedChecker: true });

    expect(result.status).toBe('approved');
    expect(result.collectionType).toBe('part_payment');
    expect(result.partPaymentId).toBe(22);
    expect(loanClosureService.tryCloseLoanIfFullyPaid).toHaveBeenCalled();
  });

  test('approvePunch stores collected prepayment instead of the scheduled EMI', async () => {
    const connection = {
      execute: jest.fn(async (sql) => {
        const text = String(sql);
        if (text.includes('FROM') && text.includes('tbl_loan_applications')) {
          return [[{ approved_amount: 30000, principal_amount: 30000 }]];
        }
        if (text.includes('COALESCE(SUM(amount)')) {
          return [[{ total: 0, interest: 0 }]];
        }
        if (text.includes('COALESCE(SUM(interest_component)')) {
          return [[{ total: 34500, interest: 4500 }]];
        }
        return [{ affectedRows: 1 }];
      }),
    };
    db.beginTransaction = jest.fn(async () => connection);
    mockApproveQueries(basePunch({
      collection_type: 'prepayment',
      collected_amount: 34500,
      reference_amount: 36300,
      amount: 36300,
      repayment_id: 7,
      loan_application_id: 32,
      collection_date: '2026-03-01',
    }));

    const result = await collectionPunchService.approvePunch(1, 5, { isElevatedChecker: true });
    const updates = connection.execute.mock.calls.map((call) => String(call[0]));
    const repaymentUpdate = connection.execute.mock.calls.find((call) =>
      String(call[0]).includes('UPDATE')
      && String(call[0]).includes('tbl_repayments')
      && String(call[0]).includes('principal_component')
      && !String(call[0]).includes('amount = 0')
    );

    expect(result.collectionType).toBe('prepayment');
    // Cash split on components only — leave schedule amount and contract total intact
    expect(repaymentUpdate[1][0]).toBe(30000);
    expect(repaymentUpdate[1][1]).toBe(4500);
    expect(repaymentUpdate[1][2]).toBe('2026-03-01 00:00:00');
    expect(repaymentUpdate[1][3]).toBe('2026-03-01');
    expect(String(repaymentUpdate[0])).toMatch(/payment_date/);
    expect(String(repaymentUpdate[0])).not.toMatch(/amount\s*=\s*\?/);
    expect(updates.some((sql) => sql.includes('total_repayment_amount'))).toBe(false);
    expect(db.commit).toHaveBeenCalled();
  });

  test('approvePunch blocks collection manager on elevated backdated punches', async () => {
    mockApproveQueries(basePunch({
      collection_type: 'prepayment',
      collected_amount: 10000,
      requires_elevated_approval: 1,
      backdate_days: 45,
      collection_date: '2026-01-01',
    }));

    await expect(
      collectionPunchService.approvePunch(1, 5, { isElevatedChecker: false })
    ).rejects.toThrow(/elevated approval/i);
  });

  test('approvePunch routes settlement through recordSettlementPayment', async () => {
    const collectionService = require('../modules/collection/services/collectionService');
    mockApproveQueries(basePunch({
      collection_type: 'settlement',
      collected_amount: 8000,
      settlement_request_id: 9,
      collection_date: getDbDate(),
    }));

    const result = await collectionPunchService.approvePunch(1, 5, { isElevatedChecker: true });

    expect(result.status).toBe('approved');
    expect(result.collectionType).toBe('settlement');
    expect(collectionService.recordSettlementPayment).toHaveBeenCalledWith(
      9,
      expect.objectContaining({ amountPaid: 8000, paymentMode: 'UPI', adminId: 5 })
    );
  });
});

describe('collectionPunchService submit validation', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    db.insert = jest.fn(async () => ({ insertId: 99 }));
    db.update = jest.fn(async () => ({ affectedRows: 1 }));
    db.queryAll = jest.fn(async () => []);
    db.query = jest.fn(async (sql, params = []) => {
      if (String(sql).includes('tbl_loan_applications')) {
        return {
          id: 50,
          lead_id: 'LM001',
          loan_account_number: 'LAN001',
          application_status: 'disbursed',
          user_id: 12,
          borrower_name: 'Test User',
          mobile: '9999999999',
          disbursed_at: '2026-01-15',
          approved_amount: 10000,
          principal_amount: 10000,
          applied_interest_rate_daily: 0.1,
        };
      }
      if (String(sql).includes('tbl_repayments')) {
        const asOfDate = String(params[0] || '');
        const dueDate = '2026-02-01';
        const daysOverdue = String(sql).includes('DATEDIFF')
          ? Math.floor((Date.parse(`${asOfDate}T00:00:00Z`) - Date.parse(`${dueDate}T00:00:00Z`)) / 86400000)
          : 10;
        return {
          id: 7,
          amount: 10000,
          penalty_component: 500,
          status: 'pending',
          due_date: dueDate,
          days_overdue: daysOverdue,
        };
      }
      if (String(sql).includes('tbl_collection_punches') && String(sql).includes('pending_approval')) {
        return null;
      }
      if (String(sql).includes('tbl_settlement_requests')) {
        return null;
      }
      return null;
    });
  });

  test('submitPunch rejects missing proof URL', async () => {
    await expect(
      collectionPunchService.submitPunch({
        loanApplicationId: 50,
        repaymentId: 7,
        referenceNo: 'UTR1234',
        paymentMode: 'UPI',
        collectedAmount: 5000,
        collectionDate: '2026-03-01',
        collectionType: 'part_payment',
        proofUrl: '',
        adminId: 1,
      })
    ).rejects.toThrow('Payment screenshot is required');
  });

  test('submitPunch rejects full payment below EMI due', async () => {
    await expect(
      collectionPunchService.submitPunch({
        loanApplicationId: 50,
        repaymentId: 7,
        referenceNo: 'UTR1234',
        paymentMode: 'UPI',
        collectedAmount: 1000,
        collectionDate: '2026-03-01',
        collectionType: 'full_payment',
        proofUrl: 'https://cdn.example/proof.jpg',
        adminId: 1,
      })
    ).rejects.toThrow('Full payment requires at least the current EMI due');
  });

  test('submitPunch accepts a full payment made on the due date when recorded later', async () => {
    const result = await collectionPunchService.submitPunch({
      loanApplicationId: 50,
      repaymentId: 7,
      referenceNo: 'UTR1234',
      paymentMode: 'UPI',
      collectedAmount: 10000,
      collectionDate: '2026-02-01',
      collectionType: 'full_payment',
      proofUrl: 'https://cdn.example/proof.jpg',
      adminId: 1,
    });

    expect(result).toMatchObject({
      status: 'pending_approval',
      collectedAmount: 10000,
      collectionDate: '2026-02-01',
    });
  });

  test('submitPunch requires an explicit payment date', async () => {
    await expect(
      collectionPunchService.submitPunch({
        loanApplicationId: 50,
        repaymentId: 7,
        referenceNo: 'UTR1234',
        paymentMode: 'UPI',
        collectedAmount: 10000,
        collectionDate: '',
        collectionType: 'full_payment',
        proofUrl: 'https://cdn.example/proof.jpg',
        adminId: 1,
      })
    ).rejects.toThrow(/payment date is required/i);
  });

  test('submitPunch rejects future payment dates', async () => {
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 2);
    const future = tomorrow.toISOString().slice(0, 10);
    await expect(
      collectionPunchService.submitPunch({
        loanApplicationId: 50,
        repaymentId: 7,
        referenceNo: 'UTR9999',
        paymentMode: 'UPI',
        collectedAmount: 10000,
        collectionDate: future,
        collectionType: 'full_payment',
        proofUrl: 'https://cdn.example/proof.jpg',
        adminId: 1,
      })
    ).rejects.toThrow(/cannot be in the future/i);
  });

  test('submitPunch rejects payment date before disbursement', async () => {
    await expect(
      collectionPunchService.submitPunch({
        loanApplicationId: 50,
        repaymentId: 7,
        referenceNo: 'UTR8888',
        paymentMode: 'UPI',
        collectedAmount: 10000,
        collectionDate: '2026-01-01',
        collectionType: 'full_payment',
        proofUrl: 'https://cdn.example/proof.jpg',
        adminId: 1,
      })
    ).rejects.toThrow(/before disbursement/i);
  });

  test('submitPunch rejects duplicate reference numbers', async () => {
    db.query = jest.fn(async (sql) => {
      const text = String(sql);
      if (text.includes('tbl_loan_applications')) {
        return {
          id: 50,
          application_status: 'disbursed',
          user_id: 12,
          disbursed_at: '2026-01-15',
          approved_amount: 10000,
          principal_amount: 10000,
          applied_interest_rate_daily: 0.1,
        };
      }
      if (text.includes('tbl_repayments') && text.includes('DATEDIFF')) {
        return {
          id: 7,
          amount: 10000,
          penalty_component: 0,
          status: 'pending',
          due_date: '2026-02-01',
          days_overdue: 0,
        };
      }
      if (text.includes('tbl_collection_punches') && text.includes('reference_no = ?')) {
        return { id: 44, status: 'approved' };
      }
      if (text.includes('tbl_collection_punches') && text.includes('pending_approval')) {
        return null;
      }
      if (text.includes('tbl_repayments')) {
        return { paid_amount: 0, total_penalty: 0, last_paid_at: null };
      }
      return null;
    });

    await expect(
      collectionPunchService.submitPunch({
        loanApplicationId: 50,
        repaymentId: 7,
        referenceNo: 'DUPEREF1',
        paymentMode: 'UPI',
        collectedAmount: 10000,
        collectionDate: getDbDate(),
        collectionType: 'full_payment',
        proofUrl: 'https://cdn.example/proof.jpg',
        adminId: 1,
      })
    ).rejects.toThrow(/Duplicate reference/i);
  });
});

describe('collection payment date helpers', () => {
  test('resolvePaymentTimestamps uses historical paid_at for backdated dates', () => {
    const result = collectionPunchService.resolvePaymentTimestamps('2026-03-01');
    expect(result.paymentDate).toBe('2026-03-01');
    if (getDbDate() > '2026-03-01') {
      expect(result.paidAt).toBe('2026-03-01 00:00:00');
      expect(result.historical).toBe(true);
    }
  });
});

describe('creditAllocation query budget', () => {
  test('autoAssignCreditManagers with no apps uses a single list query', async () => {
    jest.resetModules();
    const queryAll = jest.fn(async () => []);
    jest.doMock('../config/database', () => ({
      query: queryAll,
      queryAll,
      update: jest.fn(),
    }));
    const { autoAssignCreditManagers } = require('../modules/admin/services/allocation/creditAllocationService');
    const result = await autoAssignCreditManagers(1);
    expect(result.totalAssigned).toBe(0);
    expect(queryAll).toHaveBeenCalledTimes(1);
    expect(String(queryAll.mock.calls[0][1])).not.toMatch(/draft/);
  });
});

describe('assignCreditManagerOnSubmit', () => {
  function load(app, staff, affectedRows = 1) {
    jest.resetModules();
    const query = jest.fn(async (sql) => {
      if (String(sql).includes('FROM tbl_loan_applications')) return app;
      if (String(sql).includes('role_code')) return { role_code: 'super_admin' };
      return { affectedRows: 1 };
    });
    const queryAll = jest.fn(async () => staff);
    const update = jest.fn(async () => ({ affected_rows: affectedRows }));
    jest.doMock('../config/database', () => ({ query, queryAll, update, insert: jest.fn(), select: jest.fn() }));
    jest.doMock('../modules/loan/services/journey/stageEventService', () => ({
      recordAssignment: jest.fn(async () => true),
      recordAssignmentsBatch: jest.fn(async () => true),
    }));
    const svc = require('../modules/admin/services/allocation/creditAllocationService');
    return { svc, query, queryAll, update };
  }

  test('does not assign a draft', async () => {
    const { svc, update } = load(
      { id: 5, application_status: 'draft', credit_assigned_to: null, credit_bucket: 'fresh' },
      [{ id: 1, current_load: 0 }]
    );
    const result = await svc.assignCreditManagerOnSubmit(5, 0);
    expect(result.assigned).toBe(false);
    expect(update).not.toHaveBeenCalled();
  });

  test('gives a submitted case to the least-loaded active CM with a guarded update', async () => {
    const { svc, update, query } = load(
      { id: 5, lead_id: 'LM5', application_status: 'submitted', credit_assigned_to: null, credit_bucket: 'fresh' },
      [{ id: 2, current_load: 3 }, { id: 1, current_load: 9 }]
    );
    const result = await svc.assignCreditManagerOnSubmit(5, 0);
    expect(result).toMatchObject({ assigned: true, ownerId: 2, bucket: 'fresh' });
    expect(update.mock.calls[0][1].credit_assigned_to).toBe(2);
    expect(update.mock.calls[0][2]).toMatch(/credit_assigned_to IS NULL OR credit_assigned_to = 0/);
    const historyCall = query.mock.calls.find((c) => String(c[0]).includes('tbl_credit_allocation_history'));
    expect(historyCall[1]).toContain('system');
  });

  test('no history when another request assigned it first', async () => {
    const { svc, query } = load(
      { id: 5, application_status: 'submitted', credit_assigned_to: null, credit_bucket: 'fresh' },
      [{ id: 2, current_load: 0 }],
      0
    );
    const result = await svc.assignCreditManagerOnSubmit(5, 0);
    expect(result.assigned).toBe(false);
    expect(query.mock.calls.some((c) => String(c[0]).includes('tbl_credit_allocation_history'))).toBe(false);
  });
});
