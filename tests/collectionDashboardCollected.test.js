jest.mock('../config/database');

const db = require('../config/database');
const collectionService = require('../modules/collection/services/collectionService');

describe('getCollectionDashboard collected', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(collectionService, 'generateOverdueReport').mockResolvedValue({
      buckets: [],
      summary: { totalPrincipalDue: 39600, totalOverdueAccounts: 1, calculatedPenalty: 792 },
    });
    db.queryAll = jest.fn(async (sql) => {
      const text = String(sql);
      if (text.includes("status = 'paid'") && text.includes('paid_at >= ?')) {
        return [{ total: 40392, late_charge_total: 792, count: 1 }];
      }
      if (text.includes("status = 'pending' AND due_date < CURDATE()") && text.includes('penalty_total')) {
        return [{ count: 1, total: 39600, penalty_total: 792 }];
      }
      if (text.includes('tbl_part_payments')) {
        return [{ total: 0 }];
      }
      return [{ count: 0, total: 0 }];
    });
  });

  test('collected includes late charge; recovery rate stays on EMI amounts', async () => {
    const result = await collectionService.getCollectionDashboard({});

    expect(result.month.collected).toBe(40392);
    expect(result.month.lateChargesCollected).toBe(792);
    expect(result.month.collectedCount).toBe(1);
    // 39,600 collected EMI vs 39,600 overdue principal
    expect(result.portfolio.recoveryRatePct).toBe(50);
  });

  test('team assignment filters the due and pending totals', async () => {
    await collectionService.getCollectionDashboard({ assignedTo: [8, 9] });
    const sqls = db.queryAll.mock.calls.map((call) => String(call[0]));
    const dueToday = sqls.find((sql) => sql.includes('r.due_date = CURDATE()'));
    const pending = sqls.find((sql) => sql.includes("r.status = 'pending' AND r.due_date >= ?"));
    expect(dueToday).toContain('la.collection_assigned_to IN (?,?)');
    expect(pending).toContain('la.collection_assigned_to IN (?,?)');
    expect(collectionService.generateOverdueReport).toHaveBeenCalledWith({ assignedTo: [8, 9] });
  });
});
