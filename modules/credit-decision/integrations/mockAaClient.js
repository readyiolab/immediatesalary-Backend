/**
 * Mock AA bank statement scenarios by PAN last character.
 */

const _consentStore = {};

function initiateMockAaConsent(applicationId) {
  const handle = `CONSENT-${applicationId}`;
  _consentStore[applicationId] = 'pending';
  return handle;
}

function checkMockConsentStatus(applicationId, { autoGrant = true } = {}) {
  if (autoGrant) {
    _consentStore[applicationId] = 'granted';
  }
  return _consentStore[applicationId] || 'pending';
}

function fetchMockAaReport(panNumber) {
  const lastChar = (panNumber || '').slice(-1).toUpperCase() || '0';

  const scenarios = {
    A: {
      avg_balance: 45000,
      bounce_count: 0,
      negative_balance_days: 0,
      salary_credit_consistency_pct: 95,
      flagged_categories_found: [],
      estimated_monthly_income: 60000,
    },
    B: {
      avg_balance: 8000,
      bounce_count: 1,
      negative_balance_days: 2,
      salary_credit_consistency_pct: 75,
      flagged_categories_found: [],
      estimated_monthly_income: 32000,
    },
    C: {
      avg_balance: 500,
      bounce_count: 5,
      negative_balance_days: 12,
      salary_credit_consistency_pct: 40,
      flagged_categories_found: ['betting'],
      estimated_monthly_income: 15000,
    },
    D: {
      avg_balance: 38000,
      bounce_count: 0,
      negative_balance_days: 0,
      salary_credit_consistency_pct: 90,
      flagged_categories_found: [],
      estimated_monthly_income: 40000,
    },
  };

  return scenarios[lastChar] || scenarios.B;
}

module.exports = {
  initiateMockAaConsent,
  checkMockConsentStatus,
  fetchMockAaReport,
};
