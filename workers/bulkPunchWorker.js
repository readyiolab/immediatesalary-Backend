const crypto = require('crypto');
const rabbitmq = require('../config/rabbitmq');
const db = require('../config/database');
const TABLES = require('../config/tables');
const { QUEUES, MESSAGE_TYPES } = require('../config/queues');
const disbursementService = require('../modules/admin/services/disbursement/disbursementService');
const bulkPunchService = require('../modules/admin/services/disbursement/bulkPunchService');

const BACKOFF_MS = [0, 5000, 30000, 120000];
let consumerStarted = false;
let sweeper = null;

function concurrency() {
  const n = parseInt(process.env.BULK_PUNCH_CONCURRENCY || '3', 10);
  return Number.isFinite(n) && n > 0 ? n : 3;
}

function classifyError(err) {
  const code = String(err?.code || '');
  const msg = String(err?.message || 'Punch failed');
  if (['ER_LOCK_WAIT_TIMEOUT', 'ER_LOCK_DEADLOCK', 'PROTOCOL_CONNECTION_LOST', 'ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED'].includes(code)) {
    return { retryable: true, errorCode: 'DATABASE_TIMEOUT', errorMessage: msg };
  }
  if (/already used/i.test(msg)) return { retryable: false, errorCode: 'DUPLICATE_UTR', errorMessage: msg };
  if (/already disbursed|already punched/i.test(msg)) return { retryable: false, errorCode: 'ALREADY_PUNCHED', errorMessage: msg };
  if (/bank reference|utr/i.test(msg)) return { retryable: false, errorCode: 'INVALID_UTR', errorMessage: msg };
  if (/not found/i.test(msg)) return { retryable: false, errorCode: 'INVALID_LAN', errorMessage: msg };
  if (/permission/i.test(msg)) return { retryable: false, errorCode: 'UNAUTHORIZED', errorMessage: msg };
  if (/e-mandate|cannot punch|cannot disburse/i.test(msg)) {
    return { retryable: false, errorCode: 'BUSINESS_RULE_VIOLATION', errorMessage: msg };
  }
  return { retryable: false, errorCode: 'PUNCH_FAILED', errorMessage: msg };
}

async function claimReady(batchDbId) {
  const token = crypto.randomBytes(8).toString('hex');
  const limit = bulkPunchService.chunkSize();
  const conn = await db.beginTransaction();
  try {
    await conn.query(
      `UPDATE ${TABLES.BULK_PUNCH_ITEMS}
       SET status = 'PROCESSING', claim_token = ?, updated_at = NOW()
       WHERE batch_id = ? AND status = 'READY'
         AND (next_attempt_at IS NULL OR next_attempt_at <= NOW())
       ORDER BY id
       LIMIT ${limit}`,
      [token, batchDbId]
    );
    const [rows] = await conn.query(
      `SELECT * FROM ${TABLES.BULK_PUNCH_ITEMS} WHERE claim_token = ?`,
      [token]
    );
    await db.commit(conn);
    return rows || [];
  } catch (err) {
    await db.rollback(conn);
    throw err;
  }
}

async function finishItem(item, fields) {
  await db.query(
    `UPDATE ${TABLES.BULK_PUNCH_ITEMS}
     SET status = ?, error_code = ?, error_message = ?, retry_count = ?,
         next_attempt_at = ?, processed_at = ?, claim_token = NULL, updated_at = NOW()
     WHERE id = ? AND status = 'PROCESSING'`,
    [
      fields.status,
      fields.errorCode || null,
      fields.errorMessage ? String(fields.errorMessage).slice(0, 500) : null,
      fields.retryCount,
      fields.nextAttemptAt || null,
      fields.processedAt || null,
      item.id,
    ]
  );
}

async function processItem(item, batch) {
  const started = Date.now();
  try {
    const punchDate = item.disbursal_date instanceof Date
      ? `${item.disbursal_date.getFullYear()}-${String(item.disbursal_date.getMonth() + 1).padStart(2, '0')}-${String(item.disbursal_date.getDate()).padStart(2, '0')}`
      : String(item.disbursal_date || '').slice(0, 10);
    const result = await disbursementService.confirmDisbursement(item.disbursement_id, batch.created_by, {
      bankReferenceNo: item.bank_reference,
      disbursalDate: punchDate,
      remark: item.remark,
      ipAddress: null,
    });
    if (result?.alreadyDisbursed) {
      await finishItem(item, {
        status: 'FAILED',
        errorCode: 'ALREADY_PUNCHED',
        errorMessage: result.message || 'LAN is already punched',
        retryCount: item.retry_count,
        processedAt: new Date(),
      });
      console.log(JSON.stringify({
        event: 'bulk_punch_failure_count',
        batchId: batch.batch_code,
        correlationId: batch.correlation_id,
        itemId: item.id,
        lan: item.lan,
        errorCode: 'ALREADY_PUNCHED',
        durationMs: Date.now() - started,
      }));
      return;
    }
    await finishItem(item, {
      status: 'SUCCESS',
      retryCount: item.retry_count,
      processedAt: new Date(),
    });
    console.log(JSON.stringify({
      event: 'bulk_punch_success_count',
      batchId: batch.batch_code,
      correlationId: batch.correlation_id,
      itemId: item.id,
      lan: item.lan,
      durationMs: Date.now() - started,
    }));
  } catch (err) {
    const classified = classifyError(err);
    const nextRetry = Number(item.retry_count || 0) + 1;
    const canRetry = classified.retryable && nextRetry <= bulkPunchService.maxRetries();
    const delay = BACKOFF_MS[Math.min(nextRetry, BACKOFF_MS.length - 1)];
    const nextAttemptAt = canRetry ? new Date(Date.now() + delay) : null;
    await finishItem(item, {
      status: canRetry ? 'READY' : 'FAILED',
      errorCode: classified.errorCode,
      errorMessage: classified.errorMessage,
      retryCount: nextRetry,
      nextAttemptAt,
      processedAt: canRetry ? null : new Date(),
    });
    console.log(JSON.stringify({
      event: canRetry ? 'bulk_punch_retry_count' : 'bulk_punch_failure_count',
      batchId: batch.batch_code,
      correlationId: batch.correlation_id,
      itemId: item.id,
      lan: item.lan,
      errorCode: classified.errorCode,
      retryCount: nextRetry,
      durationMs: Date.now() - started,
    }));
  }
}

async function mapPool(items, limit, fn) {
  const queue = items.slice();
  const workers = Array.from({ length: Math.min(limit, queue.length) }, async () => {
    while (queue.length) {
      const item = queue.shift();
      if (item) await fn(item);
    }
  });
  await Promise.all(workers);
}

async function processBatch(batchDbId) {
  const batch = await db.query(`SELECT * FROM ${TABLES.BULK_PUNCH_BATCHES} WHERE id = ?`, [batchDbId]);
  if (!batch || ['CANCELLED', 'COMPLETED', 'FAILED', 'PARTIALLY_COMPLETED'].includes(batch.status)) {
    const open = batch
      ? await db.query(
        `SELECT id FROM ${TABLES.BULK_PUNCH_ITEMS}
         WHERE batch_id = ? AND status IN ('READY','PROCESSING') LIMIT 1`,
        [batchDbId]
      )
      : null;
    if (!open) return;
  }
  if (batch && !batch.started_at) {
    await db.query(
      `UPDATE ${TABLES.BULK_PUNCH_BATCHES} SET status = 'PROCESSING', started_at = COALESCE(started_at, NOW()) WHERE id = ?`,
      [batchDbId]
    );
  }
  const claimed = await claimReady(batchDbId);
  if (!claimed.length) {
    await bulkPunchService.refreshBatch(batchDbId);
    return;
  }
  console.log(JSON.stringify({
    event: 'bulk_punch_items_processed',
    batchId: batch.batch_code,
    correlationId: batch.correlation_id,
    claimed: claimed.length,
  }));
  await mapPool(claimed, concurrency(), (item) => processItem(item, batch));
  await bulkPunchService.refreshBatch(batchDbId);
  const more = await db.query(
    `SELECT id FROM ${TABLES.BULK_PUNCH_ITEMS}
     WHERE batch_id = ? AND status = 'READY' AND (next_attempt_at IS NULL OR next_attempt_at <= NOW())
     LIMIT 1`,
    [batchDbId]
  );
  if (more) bulkPunchService.publishChunk(batchDbId);
}

async function sweepReady() {
  const rows = await db.queryAll(
    `SELECT DISTINCT batch_id FROM ${TABLES.BULK_PUNCH_ITEMS}
     WHERE status = 'READY' AND (next_attempt_at IS NULL OR next_attempt_at <= NOW())
     LIMIT 20`
  );
  for (const row of rows || []) {
    try {
      await processBatch(row.batch_id);
    } catch (err) {
      console.error('[BulkPunchWorker] sweep failed:', err.message);
    }
  }
}

async function startBulkPunchWorker() {
  if (!sweeper) {
    sweeper = setInterval(() => {
      sweepReady().catch((err) => console.error('[BulkPunchWorker] sweep error:', err.message));
    }, 15000);
    if (sweeper.unref) sweeper.unref();
  }

  if (consumerStarted) return;
  try {
    const channel = rabbitmq.getChannel();
    if (!channel) {
      console.warn('[BulkPunchWorker] RabbitMQ channel missing; sweeper will process READY items');
      return;
    }
    consumerStarted = true;
    console.log(`[*] Bulk punch worker listening on ${QUEUES.BULK_PUNCH}`);
    channel.consume(QUEUES.BULK_PUNCH, async (msg) => {
      if (!msg) return;
      try {
        const payload = JSON.parse(msg.content.toString());
        if (payload.type === MESSAGE_TYPES.BULK_PUNCH_CHUNK && payload.batchId) {
          await processBatch(payload.batchId);
        }
        channel.ack(msg);
      } catch (err) {
        console.error('[BulkPunchWorker] message failed:', err.message);
        channel.nack(msg, false, false);
      }
    }, { noAck: false });
  } catch (err) {
    consumerStarted = false;
    console.error('[BulkPunchWorker] failed to start consumer:', err.message);
  }
}

module.exports = { startBulkPunchWorker, processBatch, classifyError };
