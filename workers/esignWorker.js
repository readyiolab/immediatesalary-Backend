const rabbitmq = require('../config/rabbitmq');
const { QUEUES, MESSAGE_TYPES } = require('../config/queues');
const esignService = require('../modules/kyc/services/esignService');
const socketService = require('../utils/infra/socket');

/**
 * Esign Worker
 * Handles background e-sign initiation (PDF + Digio or Digitap Digi-Sign per config).
 */
async function startEsignWorker() {
  try {
    const channel = await rabbitmq.connect();
    if (!channel) {
      console.error('[EsignWorker] Failed to initialize RabbitMQ connection');
      return;
    }

    console.log(`[*] Esign Worker is listening on ${QUEUES.ESIGN_TASK}`);

    channel.consume(QUEUES.ESIGN_TASK, async (msg) => {
      if (!msg) return;

      const content = msg.content.toString();
      let payload;

      try {
        payload = JSON.parse(content);
        console.log(`[EsignWorker] Received task: ${payload.type} for Application: ${payload.applicationId}`);

        if (payload.type === MESSAGE_TYPES.ESIGN_INITIATE) {
          const { applicationId, metadata } = payload;
          const adminId = metadata?.adminId;
          const appIdNum = Number(applicationId);

          try {
            // Initiate E-Sign synchronously within the worker context
            const result = await esignService.initiateEsign(applicationId);
            
            console.log(`[EsignWorker] Successfully initiated e-sign for App: ${applicationId}`);
            
            // Notify admin via Socket.io
            if (adminId) {
              socketService.sendToAdmin(adminId, 'ESIGN_INITIATED_SUCCESS', {
                applicationId: appIdNum,
                message: 'E-Sign request initiated successfully',
                signingUrl: result.signing_url || result.signingLink,
                tokenId: result.tokenId || null,
                provider: result.provider || null,
              });
            }

            // Broadcast to any admin view to refresh the application status/logs
            socketService.broadcast('APPLICATION_UPDATED', {
                applicationId: appIdNum,
                type: 'ESIGN_INITIATED',
                message: 'E-Sign request initiated in background'
            });
          } catch (error) {
            console.error(`[EsignWorker] Failed to initiate e-sign for App: ${applicationId}:`, error.message);
            
            // Notify admin of failure
            if (adminId) {
              socketService.sendToAdmin(adminId, 'ESIGN_INITIATED_ERROR', {
                applicationId: appIdNum,
                error: error.message || 'Failed to initiate E-Sign'
              });
            }

            socketService.broadcast('APPLICATION_UPDATED', {
                applicationId: appIdNum,
                type: 'ESIGN_ERROR',
                error: error.message
            });
          }
        }

        channel.ack(msg);
      } catch (err) {
        console.error('[EsignWorker] Error processing message content:', err);
        // Reject and don't requeue if JSON is invalid
        channel.nack(msg, false, false);
      }
    }, { noAck: false });

  } catch (error) {
    console.error('[EsignWorker] Runtime Error:', error);
  }
}

// Start the worker if this file is run directly
if (require.main === module) {
  startEsignWorker();
}

module.exports = { startEsignWorker };

