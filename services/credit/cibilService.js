/**
 * Bureau report service — direct Credgenx CRIF provider.
 * No production simulated financial data. Dev mock only when BRE_MOCK_CIBIL or explicit non-live gate.
 */
const config = require('../../config/dotenvConfig');
const digitapCreditAnalyticsService = require('./digitapCreditAnalyticsService');
const crifCredgenxService = require('./crifCredgenxService');

class CibilService {
  async fetchAndStoreReport({ userId, applicationId, force = false, overrides = null } = {}) {
    if (!userId) {
      throw new Error('Missing userId for CIBIL fetch');
    }

    // Explicit BRE mock for local rule testing only
    if (config.breMockCibil && config.nodeEnv !== 'production') {
      return this._devMockReport(userId, applicationId);
    }

    try {
      return await crifCredgenxService.fetchAndStoreReport({
        userId,
        applicationId,
        force,
        overrides,
      });
    } catch (err) {
      // Never fall back to simulated scores when live is expected or in production
      if (config.nodeEnv === 'production' || config.digitapCreditLiveEnabled) {
        throw err;
      }
      // Non-production + live disabled: surface clear integration gate error (no fake bureau)
      if (
        err.code === 'DIGITAP_CREDIT_NOT_LIVE' ||
        err.code === 'DIGITAP_CREDIT_OTP_GATE' ||
        err.code === 'DIGITAP_CREDIT_CONFIG'
      ) {
        throw err;
      }
      throw err;
    }
  }

  async getMaskedSummary(userId) {
    return digitapCreditAnalyticsService.getMaskedCrifSummary(userId);
  }

  async getPdfSignedUrl(reportId, opts) {
    return digitapCreditAnalyticsService.getCrifPdfSignedUrl(reportId, opts);
  }

  _devMockReport(userId, applicationId) {
    const now = new Date();
    return {
      id: null,
      user_id: userId,
      loan_application_id: applicationId || null,
      cibil_score: 720,
      score_date: now.toISOString().slice(0, 10),
      total_accounts: 3,
      active_accounts: 2,
      closed_accounts: 1,
      total_credit_limit: 200000,
      total_outstanding: 45000,
      credit_utilization_percent: 22.5,
      total_overdue_amount: 0,
      overdue_accounts_count: 0,
      days_past_due: 0,
      hard_inquiries_6months: 1,
      hard_inquiries_12months: 2,
      report_fetched_via: 'bre_mock',
      provider: 'mock',
      provider_result_code: 101,
      raw_report_json: JSON.stringify({ mock: true }),
      is_verified: 1,
      verification_status: 'verified',
      reused: false,
      _devMock: true,
    };
  }
}

module.exports = new CibilService();
