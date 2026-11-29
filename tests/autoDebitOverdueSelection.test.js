/**
 * autoDebitWorker selection includes calendar-overdue pending EMIs (not only T+2).
 */

jest.mock('../config/database', () => ({
  queryAll: jest.fn(),
  select: jest.fn(),
  update: jest.fn(),
  insert: jest.fn(),
  query: jest.fn(),
}));

jest.mock('../utils/infra/distributedLock', () => ({
  acquireLock: jest.fn().mockResolvedValue('token'),
  releaseLock: jest.fn().mockResolvedValue(true),
}));

jest.mock('../modules/kyc/services/mandateService', () => ({
  presentDebit: jest.fn().mockResolvedValue({ success: true }),
  settleDebitIfComplete: jest.fn().mockResolvedValue({ settled: false }),
}));

const db = require('../config/database');
const mandateService = require('../modules/kyc/services/mandateService');
const { runAutoDebitPass } = require('../workers/autoDebitWorker');

describe('autoDebitWorker overdue selection', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('SQL selects T+2 due date OR calendar overdue before today', async () => {
    db.queryAll
      .mockResolvedValueOnce([
        { repayment_id: 101, loan_application_id: 1, amount: 1000, due_date: '2020-01-01', status: 'pending' },
      ])
      .mockResolvedValueOnce([]); // pending debits poll

    await runAutoDebitPass();

    expect(db.queryAll).toHaveBeenCalled();
    const [sql, params] = db.queryAll.mock.calls[0];
    expect(sql).toMatch(/DATE\(r\.due_date\) = \?/);
    expect(sql).toMatch(/DATE\(r\.due_date\) < \?/);
    expect(sql).toMatch(/r\.status IN \('pending', 'overdue', 'under_review'\)/);
    expect(params).toHaveLength(2);
    expect(mandateService.presentDebit).toHaveBeenCalledWith(101);
  });
});
