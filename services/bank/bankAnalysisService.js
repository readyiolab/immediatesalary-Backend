const axios = require('axios');
const db = require('../../config/database');
const TABLES = require('../../config/tables');
const { withRetry, CircuitBreaker, createRetriableAxios } = require('../../utils/infra/retry');
const ANALYSIS_STATUS = {
  PENDING: 'pending',
  PROCESSING: 'processing',
  COMPLETED: 'completed',
  FAILED: 'failed'
};

const bankAnalyzerCircuit = new CircuitBreaker({ name: 'BankAnalyzerAPI', failureThreshold: 3, resetTimeout: 60000 });

const externalApiClient = createRetriableAxios({
  timeout: 20000,
  maxAttempts: 3,
  baseDelay: 1000,
  context: 'BankAnalyzerAPI'
});

class BankAnalysisService {
  constructor() {
    this.externalUrl = process.env.BANK_ANALYZER_API_URL || null;
    this.externalKey = process.env.BANK_ANALYZER_API_KEY || null;
  }

  async processBankStatementAnalysis(payload = {}) {
    const { statementId, userId, loanApplicationId } = payload;
    const statement = await this._fetchStatement(statementId, userId, loanApplicationId);
    if (!statement) {
      throw new Error('Bank statement not found for analysis');
    }

    await db.update(TABLES.BANK_STATEMENTS, { analysis_status: ANALYSIS_STATUS.PROCESSING }, 'id = ?', [statement.id]);

    try {
      const analysis = await this._runAnalysis(statement);
      const reportPayload = {
        analysis_status: ANALYSIS_STATUS.COMPLETED,
        avg_monthly_balance: analysis.avg_monthly_balance,
        average_balance: analysis.avg_monthly_balance,
        total_credits: analysis.total_credits,
        total_debits: analysis.total_debits,
        salary_credits_count: analysis.salary_credits_count,
        bounce_count: analysis.bounce_count,
        fraud_score: analysis.fraud_score || 0,
        account_aggregator_data: analysis.account_aggregator_data ? 1 : 0,
        account_aggregator_no: analysis.account_aggregator_no || statement.account_number_masked,
        account_aggregator_ifsc: analysis.account_aggregator_ifsc || statement.ifsc_code,
        analysis_report: JSON.stringify({
          source: analysis.source,
          summary: analysis.summary,
          details: analysis.details || null,
          timestamp: new Date().toISOString()
        })
      };

      await db.update(TABLES.BANK_STATEMENTS, reportPayload, 'id = ?', [statement.id]);

      // Bureau pulls are gated exclusively via credit-decision / cibilService freshness lock.
      // Do not auto-pull Digitap CRIF on bank-analysis completion (duplicate billable risk).

      return analysis;
    } catch (err) {
      console.error('[BankAnalysisService] Analysis failed:', err.message || err);
      await db.update(TABLES.BANK_STATEMENTS, {
        analysis_status: ANALYSIS_STATUS.FAILED,
        analysis_report: JSON.stringify({ error: err.message || 'Analysis failed' })
      }, 'id = ?', [statement.id]);
      throw err;
    }
  }

  async _fetchStatement(statementId, userId, loanApplicationId) {
    if (statementId) {
      const statement = await db.select(TABLES.BANK_STATEMENTS, '*', 'id = ?', [statementId]);
      if (statement) return statement;
    }

    if (userId && loanApplicationId) {
      const statement = await db.select(TABLES.BANK_STATEMENTS, '*', 'user_id = ? AND loan_application_id = ?', [userId, loanApplicationId]);
      if (statement) return statement;
    }

    if (userId) {
      return db.select(TABLES.BANK_STATEMENTS, '*', 'user_id = ? ORDER BY created_at DESC LIMIT 1', [userId]);
    }

    if (loanApplicationId) {
      return db.select(TABLES.BANK_STATEMENTS, '*', 'loan_application_id = ? ORDER BY created_at DESC LIMIT 1', [loanApplicationId]);
    }

    return null;
  }

  async _runAnalysis(statement) {
    if (this.externalUrl && this.externalKey) {
      return this._analyzeWithExternalApi(statement);
    }

    return this._simulateAnalysis(statement);
  }

  async _analyzeWithExternalApi(statement) {
    return bankAnalyzerCircuit.execute(async () => {
      return withRetry(async () => {
        const payload = {
          bankName: statement.bank_name,
          accountNumberMasked: statement.account_number_masked,
          ifscCode: statement.ifsc_code,
          statementUrl: statement.statement_url,
          fetchType: statement.fetch_type,
          statementFrom: statement.statement_from_date,
          statementTo: statement.statement_to_date,
          loanApplicationId: statement.loan_application_id,
          userId: statement.user_id
        };

        const response = await externalApiClient.post(this.externalUrl, payload, {
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.externalKey}`
          }
        });

        const data = response.data || {};
        return {
          source: 'bank_analyzer_api',
          avg_monthly_balance: data.avg_monthly_balance || data.average_balance || 0,
          total_credits: data.total_credits || 0,
          total_debits: data.total_debits || 0,
          salary_credits_count: data.salary_credits_count || 0,
          bounce_count: data.bounce_count || 0,
          fraud_score: data.fraud_score || data.bank_fraud_score || 0,
          account_aggregator_data: data.account_aggregator_data || 0,
          account_aggregator_no: data.account_aggregator_no || statement.account_number_masked,
          account_aggregator_ifsc: data.account_aggregator_ifsc || statement.ifsc_code,
          summary: data.summary || 'Bank statement analysis completed via external analyzer.',
          details: data
        };
      }, { maxAttempts: 3, context: 'ExternalBankAnalyzer' });
    }, () => this._simulateAnalysis(statement));
  }

  _simulateAnalysis(statement) {
    const avgBalance = Math.max(0, Math.round((Math.random() * 30000) + 12000));
    const totalCredits = Math.max(0, Math.round(avgBalance * 3));
    const totalDebits = Math.max(0, Math.round(avgBalance * 2.4));

    return {
      source: 'simulated',
      avg_monthly_balance: avgBalance,
      total_credits: totalCredits,
      total_debits: totalDebits,
      salary_credits_count: Math.floor(Math.random() * 3) + 1,
      bounce_count: Math.floor(Math.random() * 2),
      fraud_score: Math.floor(Math.random() * 31) + 70,
      account_aggregator_data: statement.fetch_type === 'aa_fetch' ? 1 : 0,
      account_aggregator_no: statement.account_number_masked,
      account_aggregator_ifsc: statement.ifsc_code,
      summary: 'Simulated bank statement analysis completed successfully.',
      details: {
        reason: 'Fallback analysis produced by bank analysis service'
      }
    };
  }
}

module.exports = new BankAnalysisService();
