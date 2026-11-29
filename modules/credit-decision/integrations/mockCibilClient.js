/**
 * Mock CIBIL scenarios by PAN last character (dev/demo).
 * Includes accounts[] tradelines for Income-Bureau eligibility engine.
 */

function fetchMockCibilReport(panNumber) {
  const lastChar = (panNumber || '').slice(-1).toUpperCase() || '0';

  const scenarios = {
    A: {
      score: 790,
      dpd_30_count: 0,
      dpd_90_count: 0,
      active_loans_count: 1,
      enquiries_last_90_days: 1,
      has_settlement_or_writeoff: false,
      has_active_npa: false,
      is_new_to_credit: false,
      credit_history_length_months: 72,
      pct_payments_on_time: 99,
      overall_credit_utilization_ratio: 0.22,
      current_dpd_status: 0,
      accounts: [
        { account_type: 'Personal Loan', sanctioned_amount: 25000, current_balance: 8000, status: 'active', dpd: 0, secured: false },
        { account_type: 'Home Loan', sanctioned_amount: 2000000, current_balance: 1500000, status: 'active', dpd: 0, secured: true },
      ],
    },
    B: {
      score: 690,
      dpd_30_count: 1,
      dpd_90_count: 0,
      active_loans_count: 2,
      enquiries_last_90_days: 3,
      has_settlement_or_writeoff: false,
      has_active_npa: false,
      is_new_to_credit: false,
      credit_history_length_months: 36,
      pct_payments_on_time: 94,
      overall_credit_utilization_ratio: 0.45,
      current_dpd_status: 0,
      accounts: [
        { account_type: 'Personal Loan', sanctioned_amount: 30000, current_balance: 12000, status: 'active', dpd: 0, secured: false },
        { account_type: 'Short-term Loan', sanctioned_amount: 15000, current_balance: 5000, status: 'active', dpd: 0, secured: false },
      ],
    },
    C: {
      score: 580,
      dpd_30_count: 3,
      dpd_90_count: 1,
      active_loans_count: 5,
      enquiries_last_90_days: 8,
      has_settlement_or_writeoff: true,
      has_active_npa: false,
      is_new_to_credit: false,
      credit_history_length_months: 24,
      pct_payments_on_time: 70,
      overall_credit_utilization_ratio: 0.85,
      current_dpd_status: 90,
      accounts: [
        { account_type: 'Personal Loan', sanctioned_amount: 40000, current_balance: 35000, status: 'active', dpd: 90, secured: false },
        { account_type: 'Payday Loan', sanctioned_amount: 10000, current_balance: 10000, status: 'active', dpd: 30, secured: false },
        { account_type: 'Personal Loan', sanctioned_amount: 20000, current_balance: 18000, status: 'active', dpd: 15, secured: false },
        { account_type: 'Personal Loan', sanctioned_amount: 15000, current_balance: 12000, status: 'active', dpd: 0, secured: false },
        { account_type: 'Personal Loan', sanctioned_amount: 12000, current_balance: 9000, status: 'active', dpd: 0, secured: false },
      ],
    },
    D: {
      score: 620,
      dpd_30_count: 1,
      dpd_90_count: 0,
      active_loans_count: 0,
      enquiries_last_90_days: 2,
      has_settlement_or_writeoff: false,
      has_active_npa: false,
      is_new_to_credit: false,
      credit_history_length_months: 18,
      pct_payments_on_time: 91,
      overall_credit_utilization_ratio: 0.55,
      current_dpd_status: 0,
      accounts: [],
    },
  };

  return scenarios[lastChar] || scenarios.B;
}

module.exports = { fetchMockCibilReport };
