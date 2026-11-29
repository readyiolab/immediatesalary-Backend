const eventService = require('../services/audit/eventService');
const { QUEUES } = require('../config/queues');
const rabbitmq = require('../config/rabbitmq');

/**
 * Process an audit event message
 * @param {Object} message - Parsed message { type, payload, createdAt }
 */
async function processEvent(message) {
  const { payload } = message;

  console.log(`[EventWorker] Processing: ${payload.eventType}`);

  await eventService.recordEvent({
    eventType: payload.eventType,
    targetTable: payload.targetTable,
    targetId: payload.targetId,
    userId: payload.userId || null,
    adminId: payload.adminId || null,
    payload: payload.payload || payload.data || {},
    metadata: payload.metadata || {}
  });

  console.log(`[EventWorker] ✅ Event recorded: ${payload.eventType}`);
}

/**
 * Start Event Worker
 */
async function startEventWorker() {
  try {
    const channel = await rabbitmq.connect();
    if (!channel) {
      console.error('[EventWorker] Failed to initialize RabbitMQ connection');
      return;
    }

    console.log(`[*] Event Worker listening on ${QUEUES.AUDIT_EVENTS}`);

    channel.consume(QUEUES.AUDIT_EVENTS, async (msg) => {
      if (!msg) return;
      try {
        const message = JSON.parse(msg.content.toString());
        await processEvent(message);
        channel.ack(msg);
      } catch (err) {
        console.error('[EventWorker] Processing error:', err.message);
        channel.nack(msg, false, false);
      }
    });

  } catch (error) {
    console.error('[EventWorker] Runtime Error:', error);
  }
}

// Start if run directly
if (require.main === module) {
  startEventWorker();
}

module.exports = { startEventWorker, processEvent };

