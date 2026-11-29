jest.mock('../config/database', () => ({
  query: jest.fn(),
  queryAll: jest.fn(),
  selectAll: jest.fn(),
}));

const db = require('../config/database');
const { composeLoanAccountView } = require('../modules/admin/services/account-360/loanAccountViewService');

describe('loan account statement payment labels', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    db.query.mockResolvedValue({
      id: 32,
      user_id: 31,
      lead_id: 'LM000031',
      loan_account_number: 'LAN000009',
      application_status: 'closed',
      principal_amount: 30000,
      approved_amount: 30000,
      disbursement_amount: 26460,
      total_deductions: 3540,
      total_repayment_amount: 34500,
      interest_amount: 4500,
      tenure_days: 21,
      applied_interest_rate_daily: 1,
      fee_breakdown: null,
      due_date: '2026-09-30',
      disbursed_at: '2026-09-09T00:00:00Z',
      closed_at: '2026-09-24T10:00:00Z',
    });
    db.queryAll.mockResolvedValue([{ repayment_id: 7, collection_type: 'prepayment' }]);
  });

  test('prepayment shows as Prepayment received with actual days of interest', async () => {
    const view = await composeLoanAccountView(32, {
      emis: [{
        id: 7,
        emi_number: 1,
        amount: 34500,
        principal_component: 30000,
        interest_component: 4500,
        penalty_component: 0,
        status: 'paid',
        paid_at: '2026-09-24T10:00:00Z',
        payment_mode: 'upi',
      }],
    });
    const txs = view.statement.transactions;
    const payment = txs[txs.length - 1];

    expect(payment.description).toBe('Prepayment received');
    expect(payment.badge).toBe('Prepayment');
    expect(payment.description).not.toMatch(/EMI/);
    expect(txs.some((t) => t.description === 'Interest charged (15 days @ 1%/day)')).toBe(true);
  });

  test('part payment falls back to repayment payment_mode', async () => {
    db.queryAll.mockResolvedValue([]);
    const view = await composeLoanAccountView(32, {
      emis: [{
        id: 8,
        emi_number: 1,
        amount: 34500,
        penalty_component: 0,
        status: 'paid',
        paid_at: '2026-09-24T10:00:00Z',
        payment_mode: 'part_payment',
      }],
    });
    const txs = view.statement.transactions;
    expect(txs[txs.length - 1].description).toBe('Part payment received');
  });
});
