const fs = require('fs');
const path = require('path');
const db = require('../../../config/database');
const TABLES = require('../../../config/tables');
const rabbitmq = require('../../../config/rabbitmq');
const { ROUTING_KEYS, MESSAGE_TYPES, RETRY_CONFIG } = require('../../../config/queues');

const ZIP_DIR = path.join(__dirname, '../../../uploads/document-zips');
const ZIP_TTL_MS = 60 * 60 * 1000;
const STUCK_JOB_MS = 3 * 60 * 1000;

function jobView(row) {
  if (!row) return null;
  return {
    jobId: row.id,
    applicationId: row.loan_application_id,
    status: row.status,
    fileName: row.file_name || null,
    error: row.error_message || null,
    expiresAt: row.expires_at || null,
  };
}

function isActiveJobStuck(job) {
  if (!job) return false;
  if (job.status !== 'queued' && job.status !== 'processing') return false;
  const stamp = job.updated_at || job.created_at;
  if (!stamp) return false;
  const ageMs = Date.now() - new Date(stamp).getTime();
  return Number.isFinite(ageMs) && ageMs > STUCK_JOB_MS;
}

/**
 * Build the ZIP in this process (no RabbitMQ / worker require).
 * Avoids circular require of documentZipWorker which previously surfaced as
 * "ZIP queue is unavailable and in-process fallback failed".
 */
async function runZipJobInProcess(jobId) {
  const existing = await getZipJob(jobId);
  if (!existing) return;
  if (existing.status === 'completed' && existing.file_path && fs.existsSync(existing.file_path)) {
    return;
  }
  if (existing.status === 'processing') {
    if (!isActiveJobStuck(existing)) return;
    await failZipJob(jobId, 'ZIP job stuck in processing; retrying', { retry: true });
  }
  if (existing.status === 'failed' && Number(existing.attempt_count) >= RETRY_CONFIG.MAX_RETRIES) {
    return;
  }

  const job = await claimZipJob(jobId);
  if (!job) return;

  fs.mkdirSync(ZIP_DIR, { recursive: true });
  const filePath = zipFilePath(jobId);
  try {
    const documentZipService = require('./documentZipService');
    const built = await documentZipService.writeApplicationDocumentsZip(
      job.loan_application_id,
      filePath
    );
    await completeZipJob(jobId, { filePath, fileName: built.fileName });
    console.info('[DocumentZip] In-process build completed', JSON.stringify({
      jobId: Number(jobId),
      applicationId: Number(job.loan_application_id),
      fileCount: built.fileCount,
    }));
  } catch (err) {
    try { fs.unlinkSync(filePath); } catch (_) { /* no partial file */ }
    const attempts = Number(job.attempt_count) || 1;
    const retry = attempts < RETRY_CONFIG.MAX_RETRIES && err.statusCode !== 404;
    const message = String(err.message || 'Failed to build document ZIP').slice(0, 500);
    await failZipJob(jobId, message, { retry });
    if (retry) {
      setTimeout(() => scheduleInProcessZipBuild(jobId), 2000);
    }
    console.error('[DocumentZip] In-process build failed:', message);
  }
}

function scheduleInProcessZipBuild(jobId) {
  setImmediate(() => {
    runZipJobInProcess(jobId).catch((err) => {
      console.error('[DocumentZip] In-process build crashed:', err.message);
      failZipJob(jobId, String(err.message || 'In-process ZIP build failed').slice(0, 500)).catch(() => {});
    });
  });
}

/**
 * Kick a queued/stuck job so Download All does not sit on "Queued…" forever
 * when RabbitMQ published but no consumer is processing.
 */
function ensureZipJobProgressing(job) {
  if (!job) return;
  if (job.status === 'queued') {
    scheduleInProcessZipBuild(job.id);
    return;
  }
  // Stuck "processing" cannot be claimed again — reset to queued then build.
  if (job.status === 'processing' && isActiveJobStuck(job)) {
    failZipJob(job.id, 'ZIP job stuck in processing; retrying', { retry: true })
      .then(() => scheduleInProcessZipBuild(job.id))
      .catch((err) => {
        console.error('[DocumentZip] Failed to reset stuck processing job:', err.message);
      });
  }
}

async function findReusableJob(applicationId) {
  return db.query(
    `SELECT id, loan_application_id, requester_admin_id, requester_user_id, status,
            file_path, file_name, error_message, expires_at, attempt_count,
            created_at, updated_at
     FROM ${TABLES.DOCUMENT_ZIP_JOBS}
     WHERE loan_application_id = ?
       AND (
         status IN ('queued', 'processing')
         OR (status = 'completed' AND expires_at > NOW() AND file_path IS NOT NULL)
       )
     ORDER BY id DESC
     LIMIT 1`,
    [applicationId]
  );
}

async function enqueueZipJob({ applicationId, adminId, userId }) {
  const existing = await findReusableJob(applicationId);
  if (existing) {
    if (existing.status === 'completed') {
      const fileValid =
        existing.file_path &&
        fs.existsSync(existing.file_path) &&
        (() => {
          try {
            return fs.statSync(existing.file_path).size > 0;
          } catch {
            return false;
          }
        })();
      if (fileValid) {
        return jobView(existing);
      }
      console.warn(`[DocumentZip] Reusable job ${existing.id} file is missing on disk; creating fresh ZIP job`);
    } else if (isActiveJobStuck(existing)) {
      console.warn(`[DocumentZip] Reusable job ${existing.id} is stuck in ${existing.status}; creating fresh ZIP job`);
      await failZipJob(existing.id, 'ZIP job stuck; starting a new one');
    } else {
      if (existing.status === 'queued') {
        const republished = rabbitmq.publish(ROUTING_KEYS.DOCUMENT_ZIP, {
          type: MESSAGE_TYPES.DOCUMENT_ZIP,
          jobId: existing.id,
          createdAt: new Date().toISOString(),
        });
        // Always also build in-process — claimZipJob is idempotent; avoids
        // "Queued…" forever when the message sits in a queue with no consumer.
        scheduleInProcessZipBuild(existing.id);
        console.info('[DocumentZip] Reused queued job', JSON.stringify({
          jobId: existing.id,
          applicationId: Number(applicationId),
          republished,
        }));
      }
      return jobView(existing);
    }
  }

  const inserted = await db.insert(TABLES.DOCUMENT_ZIP_JOBS, {
    loan_application_id: applicationId,
    requester_admin_id: adminId || null,
    requester_user_id: userId || null,
    status: 'queued',
  });
  const jobId = inserted.insertId;
  const published = rabbitmq.publish(ROUTING_KEYS.DOCUMENT_ZIP, {
    type: MESSAGE_TYPES.DOCUMENT_ZIP,
    jobId,
    createdAt: new Date().toISOString(),
  });
  if (!published) {
    console.warn(`[DocumentZip] Queue unavailable for job ${jobId}; building ZIP in-process`);
  }
  // Always schedule in-process build as backup (safe with claimZipJob).
  scheduleInProcessZipBuild(jobId);
  const row = await db.query(
    `SELECT id, loan_application_id, status, file_name, error_message, expires_at
     FROM ${TABLES.DOCUMENT_ZIP_JOBS} WHERE id = ?`,
    [jobId]
  );
  console.info('[DocumentZip] Job enqueued', JSON.stringify({ jobId, applicationId: Number(applicationId), published }));
  return jobView(row);
}

async function getZipJob(jobId) {
  return db.query(
    `SELECT id, loan_application_id, requester_admin_id, requester_user_id, status,
            attempt_count, file_path, file_name, error_message, expires_at, created_at, updated_at
     FROM ${TABLES.DOCUMENT_ZIP_JOBS} WHERE id = ?`,
    [jobId]
  );
}

function canReadZipJob(job, application, req) {
  const isAdmin = !!(req.admin || req.user?.isAdmin);
  if (isAdmin) return true;
  const userId = req.user?.userId || req.user?.id;
  if (!userId || !application) return false;
  return Number(application.user_id) === Number(userId);
}

async function claimZipJob(jobId) {
  const result = await db.update(
    TABLES.DOCUMENT_ZIP_JOBS,
    { status: 'processing' },
    `id = ? AND status IN ('queued', 'failed') AND attempt_count < ?`,
    [jobId, RETRY_CONFIG.MAX_RETRIES]
  );
  if (!result?.affected_rows) return null;
  await db.query(
    `UPDATE ${TABLES.DOCUMENT_ZIP_JOBS} SET attempt_count = attempt_count + 1 WHERE id = ?`,
    [jobId]
  );
  console.info('[DocumentZip] Job claimed by worker', JSON.stringify({ jobId: Number(jobId) }));
  return getZipJob(jobId);
}

async function completeZipJob(jobId, { filePath, fileName }) {
  const expiresAt = new Date(Date.now() + ZIP_TTL_MS);
  await db.update(
    TABLES.DOCUMENT_ZIP_JOBS,
    {
      status: 'completed',
      file_path: filePath,
      file_name: fileName,
      error_message: null,
      expires_at: expiresAt,
      finished_at: new Date(),
    },
    'id = ?',
    [jobId]
  );
  console.info('[DocumentZip] Job marked completed', JSON.stringify({ jobId: Number(jobId), fileName, expiresAt }));
}

async function failZipJob(jobId, message, { retry = false } = {}) {
  const text = String(message || 'Failed to build document ZIP').slice(0, 500);
  console.warn('[DocumentZip] Job marked failed', JSON.stringify({ jobId: Number(jobId), error: text, retry }));
  if (retry) {
    await db.update(
      TABLES.DOCUMENT_ZIP_JOBS,
      { status: 'queued', error_message: text },
      'id = ? AND status = ?',
      [jobId, 'processing']
    );
    return;
  }
  await db.update(
    TABLES.DOCUMENT_ZIP_JOBS,
    { status: 'failed', error_message: text, finished_at: new Date() },
    'id = ?',
    [jobId]
  );
}

function zipFilePath(jobId) {
  return path.join(ZIP_DIR, `${Number(jobId)}.zip`);
}

async function sweepExpiredZipJobs() {
  const rows = await db.queryAll(
    `SELECT id, file_path FROM ${TABLES.DOCUMENT_ZIP_JOBS}
     WHERE expires_at IS NOT NULL AND expires_at < NOW()`
  );
  for (const row of rows || []) {
    if (row.file_path) {
      try { fs.unlinkSync(row.file_path); } catch (_) { /* already gone */ }
    }
    await db.delete(TABLES.DOCUMENT_ZIP_JOBS, 'id = ?', [row.id]);
  }

  const stuck = await db.queryAll(
    `SELECT id, file_path FROM ${TABLES.DOCUMENT_ZIP_JOBS}
     WHERE status = 'processing' AND updated_at < DATE_SUB(NOW(), INTERVAL 20 MINUTE)`
  );
  for (const row of stuck || []) {
    if (row.file_path) {
      try { fs.unlinkSync(row.file_path); } catch (_) { /* already gone */ }
    }
    await failZipJob(row.id, 'ZIP build timed out');
  }

  const waiting = await db.queryAll(
    `SELECT id FROM ${TABLES.DOCUMENT_ZIP_JOBS}
     WHERE status = 'queued' AND updated_at < DATE_SUB(NOW(), INTERVAL 2 MINUTE)`
  );
  for (const row of waiting || []) {
    rabbitmq.publish(ROUTING_KEYS.DOCUMENT_ZIP, {
      type: MESSAGE_TYPES.DOCUMENT_ZIP,
      jobId: row.id,
      createdAt: new Date().toISOString(),
    });
  }
}

module.exports = {
  ZIP_DIR,
  enqueueZipJob,
  getZipJob,
  canReadZipJob,
  claimZipJob,
  completeZipJob,
  failZipJob,
  zipFilePath,
  sweepExpiredZipJobs,
  jobView,
  ensureZipJobProgressing,
  scheduleInProcessZipBuild,
};
