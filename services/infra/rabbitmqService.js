/**
 * RabbitMQ Producer Service
 * 
 * High-level API for publishing messages to RabbitMQ queues.
 * Falls back to synchronous execution when RabbitMQ is unavailable.
 * 
 * Usage:
 *   const rabbitmqService = require('../services/infra/rabbitmqService');
 *   rabbitmqService.publishNotification('sanction_letter', { userEmail, userName, ... });
 */

const rabbitmq = require('../../config/rabbitmq');
const { ROUTING_KEYS, MESSAGE_TYPES } = require('../../config/queues');

class RabbitMQService {

  // ==========================================
  // EMAIL NOTIFICATIONS
  // ==========================================

  /**
   * Publish an email notification to the queue.
   * @param {string} type - One of MESSAGE_TYPES (e.g., 'sanction_letter', 'offer_email')
   * @param {Object} payload - Data needed to send the email
   * @returns {boolean} true if queued, false if fallback needed
   */
  publishNotification(type, payload) {
    const message = {
      type,
      payload,
      createdAt: new Date().toISOString()
    };

    const published = rabbitmq.publish(ROUTING_KEYS.EMAIL, message);

    if (published) {
      console.log(`[RabbitMQ:Producer] 📧 Queued email: ${type}`);
    } else {
      console.warn(`[RabbitMQ:Producer] ⚠️ RabbitMQ unavailable, email '${type}' needs sync fallback`);
    }

    return published;
  }

  /**
   * Publish an SMS notification to the queue.
   * @param {string} type - One of MESSAGE_TYPES (e.g., 'sms_otp')
   * @param {Object} payload - Data needed to send the SMS
   * @returns {boolean} true if queued, false if fallback needed
   */
  publishSMS(type, payload) {
    const message = {
      type,
      payload,
      createdAt: new Date().toISOString()
    };

    const published = rabbitmq.publish(ROUTING_KEYS.SMS, message);

    if (published) {
      console.log(`[RabbitMQ:Producer] 📱 Queued SMS: ${type}`);
    } else {
      console.warn(`[RabbitMQ:Producer] ⚠️ RabbitMQ unavailable, SMS '${type}' needs sync fallback`);
    }

    return published;
  }

  // ==========================================
  // AUDIT EVENTS
  // ==========================================

  /**
   * Publish an audit event to the queue.
   * @param {string} eventType - e.g., 'LOAN_SUBMITTED', 'ADMIN_STATUS_CHANGE_APPROVED'
   * @param {Object} eventData - Full event data (targetTable, targetId, userId, etc.)
   * @returns {boolean} true if queued, false if fallback needed
   */
  publishEvent(eventType, eventData) {
    const message = {
      type: MESSAGE_TYPES.AUDIT_EVENT,
      payload: {
        eventType,
        ...eventData
      },
      createdAt: new Date().toISOString()
    };

    const published = rabbitmq.publish(ROUTING_KEYS.EVENT, message);

    if (published) {
      console.log(`[RabbitMQ:Producer] 📝 Queued event: ${eventType}`);
    } else {
      console.warn(`[RabbitMQ:Producer] ⚠️ RabbitMQ unavailable, event '${eventType}' needs sync fallback`);
    }

    return published;
  }

  // ==========================================
  // DEAD LETTER QUEUE (DLQ)
  // ==========================================

  /**
   * Manually route a hopelessly failed message to the DLQ.
   * Useful when max retries are exceeded in worker execution.
   */
  publishToDLQ(originalRoutingKey, payload, errorReason) {
    const message = {
      type: 'DEAD_LETTER_EVENT',
      payload: {
        originalRoutingKey,
        originalPayload: payload,
        errorReason
      },
      createdAt: new Date().toISOString()
    };

    const published = rabbitmq.publish(ROUTING_KEYS.DLQ, message);

    if (published) {
      console.log(`[RabbitMQ:Producer] ☠️ Routed failed message to DLQ (Reason: ${errorReason})`);
    } else {
      console.error(`[RabbitMQ:Producer] 🚨 CRITICAL: Failed to push to DLQ, message lost!`);
    }

    return published;
  }
  /**
   * Publish an E-sign initiation task
   * @param {string|number} applicationId Application ID
   * @param {object} metadata Additional metadata like adminId
   */
  publishEsignTask(applicationId, metadata = {}) {
    const message = {
      type: MESSAGE_TYPES.ESIGN_INITIATE,
      applicationId,
      metadata,
      createdAt: new Date().toISOString()
    };

    const published = rabbitmq.publish(ROUTING_KEYS.ESIGN_INITIATE, message);

    if (published) {
      console.log(`[RabbitMQ:Producer] ✍️ Queued e-sign task for application: ${applicationId}`);
    } else {
      console.warn(`[RabbitMQ:Producer] ⚠️ RabbitMQ unavailable, e-sign for '${applicationId}' needs sync fallback`);
    }

    return published;
  }

  /**
   * Publish a bank statement analysis task.
   * @param {object} payload - Should include statementId and userId.
   */
  publishBankAnalysisTask(payload) {
    const message = {
      type: MESSAGE_TYPES.BANK_STATEMENT_ANALYSIS,
      payload,
      createdAt: new Date().toISOString()
    };

    const published = rabbitmq.publish(ROUTING_KEYS.BANK_ANALYSIS, message);

    if (published) {
      console.log(`[RabbitMQ:Producer] 🏦 Queued bank statement analysis task for statementId: ${payload.statementId}`);
    } else {
      console.warn(`[RabbitMQ:Producer] ⚠️ RabbitMQ unavailable, bank analysis for statement '${payload.statementId}' needs sync fallback`);
    }

    return published;
  }

  /**
   * Publish a CIBIL report fetch task.
   * @param {object} payload - Should include userId and applicationId.
   */
  publishCibilFetchTask(payload) {
    const message = {
      type: MESSAGE_TYPES.CIBIL_REPORT_FETCH,
      payload,
      createdAt: new Date().toISOString()
    };

    const published = rabbitmq.publish(ROUTING_KEYS.BANK_ANALYSIS, message);

    if (published) {
      console.log(`[RabbitMQ:Producer] 📄 Queued CIBIL report fetch task for userId: ${payload.userId}`);
    } else {
      console.warn(`[RabbitMQ:Producer] ⚠️ RabbitMQ unavailable, CIBIL fetch for user '${payload.userId}' needs sync fallback`);
    }

    return published;
  }

  /**
   * Publish Income-Bureau eligibility reassessment.
   * @param {object} payload - { applicationId, assessedBy? }
   * @returns {boolean} true if queued; caller should sync-fallback when false
   */
  publishEligibilityReassess(payload) {
    const message = {
      type: MESSAGE_TYPES.ELIGIBILITY_REASSESS,
      payload,
      createdAt: new Date().toISOString(),
    };

    const published = rabbitmq.publish(ROUTING_KEYS.BANK_ANALYSIS, message);

    if (published) {
      console.log(
        `[RabbitMQ:Producer] Queued eligibility reassessment for applicationId: ${payload.applicationId}`
      );
    } else {
      console.warn(
        `[RabbitMQ:Producer] RabbitMQ unavailable, eligibility reassessment for app '${payload.applicationId}' needs sync fallback`
      );
    }

    return published;
  }
}

// Singleton
module.exports = new RabbitMQService();
