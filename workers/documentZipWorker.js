const fs = require('fs');
const rabbitmq = require('../config/rabbitmq');
const { QUEUES, MESSAGE_TYPES, ROUTING_KEYS, RETRY_CONFIG } = require('../config/queues');
const { calculateDelay } = require('../utils/infra/retry');
const documentZipService = require('../modules/document/services/documentZipService');
const zipJobs = require('../modules/document/services/documentZipJobService');

let consumerStarted = false;
let consumerStarting = false;
let restartTimer = null;
let sweeper = null;

function scheduleConsumerRestart() {
  if (restartTimer) return;
  restartTimer = setTimeout(() => {
    restartTimer = null;
    startDocumentZipWorker().catch((err) => {
      console.error('[DocumentZipWorker] Restart failed:', err.message);
    });
  }, 5000);
  if (typeof restartTimer.unref === 'function') restartTimer.unref();
}

async function processZipJob(jobId) {
  const existing = await zipJobs.getZipJob(jobId);
  if (!existing) return;
  if (existing.status === 'completed' && existing.file_path && fs.existsSync(existing.file_path)) {
    return;
  }
  // Another worker is actively building; leave it alone unless it is stuck.
  if (existing.status === 'processing') {
    const stamp = existing.updated_at || existing.created_at;
    const ageMs = stamp ? Date.now() - new Date(stamp).getTime() : 0;
    if (Number.isFinite(ageMs) && ageMs < 3 * 60 * 1000) return;
    await zipJobs.failZipJob(jobId, 'ZIP job stuck in processing; retrying', { retry: true });
  }
  if (existing.status === 'failed' && Number(existing.attempt_count) >= RETRY_CONFIG.MAX_RETRIES) {
    return;
  }

  const job = await zipJobs.claimZipJob(jobId);
  if (!job) return;

  const startedAt = Date.now();
  const queuedAt = job.created_at ? new Date(job.created_at).getTime() : NaN;
  const filePath = zipJobs.zipFilePath(jobId);
  try {
    const built = await documentZipService.writeApplicationDocumentsZip(job.loan_application_id, filePath);
    await zipJobs.completeZipJob(jobId, { filePath, fileName: built.fileName });
    console.info('[DocumentZipWorker] Job completed', JSON.stringify({
      jobId,
      applicationId: Number(job.loan_application_id),
      queueWaitMs: Number.isFinite(queuedAt) ? Math.max(0, startedAt - queuedAt) : null,
      processMs: Date.now() - startedAt,
      fileCount: built.fileCount,
      zipBytes: fs.statSync(filePath).size,
    }));
  } catch (err) {
    try { fs.unlinkSync(filePath); } catch (_) { /* no partial file */ }
    const attempts = Number(job.attempt_count) || 1;
    const retry = attempts < RETRY_CONFIG.MAX_RETRIES && err.statusCode !== 404;
    await zipJobs.failZipJob(jobId, err.message, { retry });
    if (retry) {
      const delayMs = Math.max(
        0,
        Math.round(
          calculateDelay(attempts, {
            baseDelay: RETRY_CONFIG.RETRY_DELAY_MS,
            maxDelay: RETRY_CONFIG.RETRY_MAX_DELAY_MS,
            factor: RETRY_CONFIG.RETRY_FACTOR,
            jitter: RETRY_CONFIG.RETRY_JITTER,
          })
        )
      );
      setTimeout(() => {
        rabbitmq.publish(ROUTING_KEYS.DOCUMENT_ZIP, {
          type: MESSAGE_TYPES.DOCUMENT_ZIP,
          jobId,
          createdAt: new Date().toISOString(),
        });
      }, delayMs);
    } else {
      throw err;
    }
  }
}

async function startDocumentZipWorker() {
  if (consumerStarted || consumerStarting) return;
  consumerStarting = true;
  try {
    if (!rabbitmq.isConnected) await rabbitmq.connect();
    const channel = await rabbitmq.createConsumerChannel(1);
    if (!channel) {
      console.error('[DocumentZipWorker] Failed to open a consumer channel');
      scheduleConsumerRestart();
      return;
    }

    let channelUnavailable = false;
    channel.on('error', (err) => {
      console.error('[DocumentZipWorker] Consumer channel error:', err.message);
      channelUnavailable = true;
      consumerStarted = false;
      scheduleConsumerRestart();
    });
    channel.on('close', () => {
      console.warn('[DocumentZipWorker] Consumer channel closed; restarting consumer');
      channelUnavailable = true;
      consumerStarted = false;
      scheduleConsumerRestart();
    });

    await channel.consume(QUEUES.DOCUMENT_ZIP, async (msg) => {
      if (!msg) return;
      try {
        const message = JSON.parse(msg.content.toString());
        if (message.type !== MESSAGE_TYPES.DOCUMENT_ZIP || !message.jobId) {
          channel.ack(msg);
          return;
        }
        await processZipJob(message.jobId);
        channel.ack(msg);
      } catch (err) {
        console.error('[DocumentZipWorker]', err.message);
        channel.nack(msg, false, false);
      }
    });
    if (channelUnavailable) {
      scheduleConsumerRestart();
      return;
    }
    consumerStarted = true;
    console.log(`[*] Document ZIP worker listening on ${QUEUES.DOCUMENT_ZIP}`);

    if (!sweeper) {
      sweeper = setInterval(() => {
        zipJobs.sweepExpiredZipJobs().catch((err) => {
          console.error('[DocumentZipWorker] sweep failed:', err.message);
        });
      }, 60 * 1000);
      if (typeof sweeper.unref === 'function') sweeper.unref();
    }
  } catch (err) {
    console.error('[DocumentZipWorker] Runtime error:', err.message);
    consumerStarted = false;
    scheduleConsumerRestart();
  } finally {
    consumerStarting = false;
  }
}

module.exports = { startDocumentZipWorker, processZipJob };
