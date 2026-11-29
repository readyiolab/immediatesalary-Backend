const { QUEUES, MESSAGE_TYPES } = require('../config/queues');
const rabbitmq = require('../config/rabbitmq');
const bankAnalysisService = require('../services/bank/bankAnalysisService');
const cibilService = require('../services/credit/cibilService');
const creditDecisionService = require('../modules/credit-decision/services/creditDecisionService');

async function processBankAnalysisMessage(message) {
  const { type, payload } = message;

  console.log(`[BankAnalysisWorker] Received message type=${type}`);

  switch (type) {
    case MESSAGE_TYPES.BANK_STATEMENT_ANALYSIS:
      await bankAnalysisService.processBankStatementAnalysis(payload);
      break;

    case MESSAGE_TYPES.CIBIL_REPORT_FETCH: {
      await cibilService.fetchAndStoreReport(payload);
      if (payload.applicationId && process.env.BRE_AUTO_CREDIT_DECISION === 'true') {
        try {
          await creditDecisionService.runCreditDecisionForApplicationId(payload.applicationId);
          console.log(`[BankAnalysisWorker] Auto credit decision completed for app ${payload.applicationId}`);
        } catch (err) {
          console.warn('[BankAnalysisWorker] Auto credit decision skipped:', err.message);
        }
      }
      break;
    }

    case MESSAGE_TYPES.ELIGIBILITY_REASSESS: {
      const { assessEligibility } = require('../modules/credit-decision/services/loanEligibilityEngine');
      const applicationId = payload?.applicationId;
      if (!applicationId) {
        throw new Error('ELIGIBILITY_REASSESS requires applicationId');
      }
      const result = await assessEligibility(applicationId, {
        assessedBy: payload.assessedBy || null,
      });
      console.log(
        `[BankAnalysisWorker] Eligibility reassessed for app ${applicationId}: ${result.decision} ₹${result.final_eligible_amount}`
      );
      break;
    }

    default:
      console.warn(`[BankAnalysisWorker] Unknown message type: ${type}`);
  }
}

async function startBankAnalysisWorker() {
  try {
    const channel = await rabbitmq.connect();
    if (!channel) {
      console.error('[BankAnalysisWorker] Failed to initialize RabbitMQ connection');
      return;
    }

    console.log(`[*] Bank Analysis Worker listening on ${QUEUES.BANK_ANALYSIS_TASK}`);

    channel.consume(QUEUES.BANK_ANALYSIS_TASK, async (msg) => {
      if (!msg) return;

      try {
        const message = JSON.parse(msg.content.toString());
        await processBankAnalysisMessage(message);
        channel.ack(msg);
      } catch (err) {
        console.error('[BankAnalysisWorker] Processing error:', err.message || err);
        channel.nack(msg, false, false);
      }
    });
  } catch (error) {
    console.error('[BankAnalysisWorker] Runtime Error:', error);
  }
}

if (require.main === module) {
  startBankAnalysisWorker();
}

module.exports = { startBankAnalysisWorker, processBankAnalysisMessage };
