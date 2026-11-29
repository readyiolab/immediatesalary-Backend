/**
 * Bulk Apply Reference batches.
 * Create stores rows and returns a batch id. Punching runs in the worker
 * through disbursementService.confirmDisbursement, one item at a time.
 */
const crypto = require('crypto');
const db = require('../../../../config/database');
const TABLES = require('../../../../config/tables');
const rabbitmq = require('../../../../config/rabbitmq');
const { ROUTING_KEYS, MESSAGE_TYPES } = require('../../../../config/queues');
const { getDbTimestamp } = require('../../../../utils/common/helpers');
const disbursalSheetService = require('./disbursalSheetService');

const TERMINAL_BATCH = ['COMPLETED', 'PARTIALLY_COMPLETED', 'FAILED', 'CANCELLED'];
const BUSINESS_CODES = new Set([
  'INVALID_LAN',
  'INVALID_UTR',
  'INVALID_DATE',
  'DUPLICATE_LAN_IN_BATCH',
  'DUPLICATE_UTR_IN_BATCH',
  'DUPLICATE_UTR',
  'ALREADY_PUNCHED',
  'NOT_ELIGIBLE',
  'UNAUTHORIZED',
  'BUSINESS_RULE_VIOLATION',
]);

function maxBatchSize() {
  const n = parseInt(process.env.BULK_PUNCH_MAX_BATCH || '2000', 10);
  return Number.isFinite(n) && n > 0 ? n : 2000;
}

function chunkSize() {
  const n = parseInt(process.env.BULK_PUNCH_CHUNK_SIZE || '25', 10);
  return Number.isFinite(n) && n > 0 ? n : 25;
}

function maxRetries() {
  const n = parseInt(process.env.BULK_PUNCH_MAX_RETRIES || '3', 10);
  return Number.isFinite(n) && n >= 0 ? n : 3;
}

function normalizeUtr(value) {
  return String(value || '').trim().toUpperCase();
}

function parseDisbursalDate(value) {
  const raw = String(value || '').trim();
  const s = /^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : raw;
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  const dmy = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s);
  let y;
  let m;
  let d;
  if (iso) {
    y = Number(iso[1]);
    m = Number(iso[2]);
    d = Number(iso[3]);
  } else if (dmy) {
    d = Number(dmy[1]);
    m = Number(dmy[2]);
    y = Number(dmy[3]);
  } else {
    return null;
  }
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function normalizeItems(rawItems) {
  return (Array.isArray(rawItems) ? rawItems : []).map((row) => ({
    lan: String(row.lan || row.loanNo || row.loanAccount || '').trim(),
    bankReference: normalizeUtr(row.bankReference || row.bankReferenceNo || row.utr),
    disbursalDate: row.disbursalDate || row.disbursal_date || '',
    remark: row.remark != null ? String(row.remark).slice(0, 2000) : '',
    disbursementId: row.disbursementId ? Number(row.disbursementId) : null,
  }));
}

/** In-batch checks only. Database eligibility is applied afterwards. */
function flagInBatch(items) {
  const lanCount = new Map();
  const utrCount = new Map();
  for (const item of items) {
    if (item.lan) lanCount.set(item.lan, (lanCount.get(item.lan) || 0) + 1);
    if (item.bankReference) utrCount.set(item.bankReference, (utrCount.get(item.bankReference) || 0) + 1);
  }
  return items.map((item) => {
    if (!item.lan) {
      return { ...item, ok: false, errorCode: 'INVALID_LAN', errorMessage: 'LAN is required' };
    }
    if ((lanCount.get(item.lan) || 0) > 1) {
      return { ...item, ok: false, errorCode: 'DUPLICATE_LAN_IN_BATCH', errorMessage: 'LAN is repeated in this batch' };
    }
    if (!item.bankReference || item.bankReference.length < 5) {
      return { ...item, ok: false, errorCode: 'INVALID_UTR', errorMessage: 'Fill the bank UTR' };
    }
    if ((utrCount.get(item.bankReference) || 0) > 1) {
      return { ...item, ok: false, errorCode: 'DUPLICATE_UTR_IN_BATCH', errorMessage: 'UTR is repeated in this batch' };
    }
    const date = parseDisbursalDate(item.disbursalDate);
    if (!date) {
      return { ...item, ok: false, errorCode: 'INVALID_DATE', errorMessage: 'Write the date like 10-10-2026' };
    }
    return { ...item, disbursalDate: date, ok: true, errorCode: null, errorMessage: null };
  });
}

async function lookupExported(lans) {
  const found = new Map();
  const unique = [...new Set(lans.filter(Boolean))];
  for (let i = 0; i < unique.length; i += 400) {
    const slice = unique.slice(i, i + 400);
    const placeholders = slice.map(() => '?').join(',');
    const rows = await db.queryAll(
      `SELECT d.id AS disbursement_id, d.status AS disb_status, d.sheet_status,
              la.loan_account_number, la.lead_id, la.application_status
       FROM ${TABLES.DISBURSEMENTS} d
       JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = d.loan_application_id
       WHERE la.loan_account_number IN (${placeholders})
          OR la.lead_id IN (${placeholders})
       ORDER BY d.id DESC`,
      [...slice, ...slice]
    );
    for (const row of rows || []) {
      const keys = [row.loan_account_number, row.lead_id].filter(Boolean);
      for (const key of keys) {
        if (!found.has(key)) found.set(key, []);
        found.get(key).push(row);
      }
    }
  }
  return found;
}

async function lookupUsedUtrs(utrs) {
  const used = new Set();
  const unique = [...new Set(utrs.filter(Boolean))];
  for (let i = 0; i < unique.length; i += 400) {
    const slice = unique.slice(i, i + 400);
    const placeholders = slice.map(() => '?').join(',');
    const rows = await db.queryAll(
      `SELECT UPPER(TRIM(bank_reference_no)) AS ref
       FROM ${TABLES.DISBURSEMENTS}
       WHERE status = 'success' AND UPPER(TRIM(bank_reference_no)) IN (${placeholders})`,
      slice
    );
    for (const row of rows || []) {
      if (row.ref) used.add(row.ref);
    }
  }
  return used;
}

function pickExported(matches) {
  return (matches || []).find((row) => row.sheet_status === 'exported' && row.application_status !== 'disbursed')
    || (matches || []).find((row) => row.sheet_status === 'exported')
    || null;
}

async function classifyItems(rawItems) {
  const flagged = flagInBatch(normalizeItems(rawItems));
  const lookupLans = flagged.filter((row) => row.ok).map((row) => row.lan);
  const lookupUtrs = flagged.filter((row) => row.ok).map((row) => row.bankReference);
  const [byLan, usedUtrs] = await Promise.all([
    lookupExported(lookupLans),
    lookupUsedUtrs(lookupUtrs),
  ]);

  const rows = flagged.map((row) => {
    if (!row.ok) return row;
    if (usedUtrs.has(row.bankReference)) {
      return { ...row, ok: false, errorCode: 'DUPLICATE_UTR', errorMessage: 'UTR is already used on a successful disbursement' };
    }
    const matches = byLan.get(row.lan) || [];
    if (!matches.length) {
      return { ...row, ok: false, errorCode: 'INVALID_LAN', errorMessage: 'LAN was not found' };
    }
    const exported = pickExported(matches);
    if (!exported) {
      const punched = matches.some((m) => m.disb_status === 'success' || m.application_status === 'disbursed' || m.sheet_status === 'punched');
      if (punched) {
        return { ...row, ok: false, errorCode: 'ALREADY_PUNCHED', errorMessage: 'LAN is already punched' };
      }
      return { ...row, ok: false, errorCode: 'NOT_ELIGIBLE', errorMessage: 'LAN is not on Sent to bank' };
    }
    if (exported.application_status === 'disbursed' || exported.disb_status === 'success' || exported.sheet_status === 'punched') {
      return { ...row, ok: false, errorCode: 'ALREADY_PUNCHED', errorMessage: 'LAN is already punched' };
    }
    return { ...row, ok: true, disbursementId: exported.disbursement_id };
  });

  const summary = {
    total: rows.length,
    ready: rows.filter((r) => r.ok).length,
    duplicate: rows.filter((r) => r.errorCode === 'DUPLICATE_LAN_IN_BATCH' || r.errorCode === 'DUPLICATE_UTR_IN_BATCH').length,
    invalid: rows.filter((r) => !r.ok && r.errorCode !== 'DUPLICATE_LAN_IN_BATCH' && r.errorCode !== 'DUPLICATE_UTR_IN_BATCH').length,
  };
  return { rows, summary };
}

function batchPayload(batch) {
  return {
    batchId: batch.batch_code,
    status: batch.status,
    totalRecords: Number(batch.total_records || 0),
    pendingRecords: Number(batch.pending_records || 0),
    processingRecords: Number(batch.processing_records || 0),
    successRecords: Number(batch.success_records || 0),
    failedRecords: Number(batch.failed_records || 0),
    skippedRecords: Number(batch.skipped_records || 0),
    cancelledRecords: Number(batch.cancelled_records || 0),
    parentBatchId: batch.parent_batch_code || null,
    createdAt: batch.created_at,
    startedAt: batch.started_at,
    completedAt: batch.completed_at,
    correlationId: batch.correlation_id,
  };
}

async function loadBatchByCode(batchCode) {
  return db.query(
    `SELECT b.*, p.batch_code AS parent_batch_code
     FROM ${TABLES.BULK_PUNCH_BATCHES} b
     LEFT JOIN ${TABLES.BULK_PUNCH_BATCHES} p ON p.id = b.parent_batch_id
     WHERE b.batch_code = ?`,
    [batchCode]
  );
}

function publishChunk(batchId) {
  const sent = rabbitmq.publish(ROUTING_KEYS.BULK_PUNCH, {
    type: MESSAGE_TYPES.BULK_PUNCH_CHUNK,
    batchId,
    correlationId: null,
  });
  if (!sent) {
    console.warn(`[BulkPunch] queue unavailable; sweeper will pick up batch ${batchId}`);
  }
  return sent;
}

async function nextBatchCode() {
  const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const prefix = `BP-${day}-`;
  const row = await db.query(
    `SELECT batch_code FROM ${TABLES.BULK_PUNCH_BATCHES}
     WHERE batch_code LIKE ? ORDER BY id DESC LIMIT 1`,
    [`${prefix}%`]
  );
  const seq = row?.batch_code ? Number(String(row.batch_code).slice(prefix.length)) + 1 : 1;
  return `${prefix}${String(seq).padStart(3, '0')}`;
}

async function insertItems(batchDbId, batchCode, rows) {
  const size = 200;
  for (let i = 0; i < rows.length; i += size) {
    const slice = rows.slice(i, i + size);
    const values = [];
    const params = [];
    for (const row of slice) {
      const queued = row.ok;
      values.push('(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
      params.push(
        batchDbId,
        row.disbursementId || null,
        row.lan,
        row.bankReference || null,
        row.disbursalDate || null,
        row.remark || null,
        queued ? 'READY' : (row.errorCode === 'DUPLICATE_LAN_IN_BATCH' || row.errorCode === 'DUPLICATE_UTR_IN_BATCH' ? 'FAILED' : 'FAILED'),
        queued ? null : row.errorCode,
        queued ? null : row.errorMessage,
        `${batchCode}:${row.lan || crypto.randomBytes(4).toString('hex')}`
      );
    }
    await db.insertAll(
      `INSERT INTO ${TABLES.BULK_PUNCH_ITEMS}
        (batch_id, disbursement_id, lan, bank_reference, disbursal_date, remark, status, error_code, error_message, idempotency_key)
       VALUES ${values.join(',')}`,
      params
    );
  }
}

async function refreshBatch(batchDbId) {
  const counts = await db.queryAll(
    `SELECT status, COUNT(*) AS c FROM ${TABLES.BULK_PUNCH_ITEMS} WHERE batch_id = ? GROUP BY status`,
    [batchDbId]
  );
  const by = {};
  for (const row of counts || []) by[row.status] = Number(row.c);
  const pending = (by.PENDING || 0) + (by.VALIDATING || 0) + (by.READY || 0);
  const processing = by.PROCESSING || 0;
  const success = by.SUCCESS || 0;
  const failed = by.FAILED || 0;
  const skipped = by.SKIPPED || 0;
  const cancelled = by.CANCELLED || 0;
  const total = pending + processing + success + failed + skipped + cancelled;
  let status = 'PROCESSING';
  if (pending === 0 && processing === 0) {
    if (cancelled > 0 && success === 0 && failed === 0) status = 'CANCELLED';
    else if (success > 0 && failed === 0 && skipped === 0) status = 'COMPLETED';
    else if (success > 0) status = 'PARTIALLY_COMPLETED';
    else if (failed > 0 || skipped > 0) status = 'FAILED';
    else status = 'CANCELLED';
  } else if (processing > 0 || success > 0 || failed > 0) {
    status = 'PROCESSING';
  } else {
    status = 'READY';
  }
  const done = pending === 0 && processing === 0;
  await db.query(
    `UPDATE ${TABLES.BULK_PUNCH_BATCHES}
     SET status = ?, total_records = ?, pending_records = ?, processing_records = ?,
         success_records = ?, failed_records = ?, skipped_records = ?, cancelled_records = ?,
         completed_at = CASE WHEN ? THEN COALESCE(completed_at, NOW()) ELSE NULL END,
         updated_at = NOW()
     WHERE id = ?`,
    [status, total, pending, processing, success, failed, skipped, cancelled, done ? 1 : 0, batchDbId]
  );
  return { status, total, pending, processing, success, failed, skipped, cancelled };
}

function assertNoInBatchDuplicates(rows) {
  const dup = rows.filter((r) => r.errorCode === 'DUPLICATE_LAN_IN_BATCH' || r.errorCode === 'DUPLICATE_UTR_IN_BATCH');
  if (dup.length) {
    const err = new Error('Fix duplicate LAN or UTR values in this batch before submitting');
    err.statusCode = 400;
    err.details = { rows: dup.map(publicRow), summary: null };
    throw err;
  }
}

function publicRow(row) {
  return {
    lan: row.lan,
    bankReference: row.bankReference || row.bank_reference || null,
    disbursalDate: row.disbursalDate || row.disbursal_date || null,
    remark: row.remark || null,
    status: row.status || (row.ok ? 'READY' : 'FAILED'),
    errorCode: row.errorCode || row.error_code || null,
    errorMessage: row.errorMessage || row.error_message || null,
    ok: row.ok != null ? row.ok : row.status === 'SUCCESS' || row.status === 'READY',
  };
}

async function assertPunchAccess(adminId) {
  const roleCode = await disbursalSheetService.getAdminRoleCode(adminId);
  disbursalSheetService.assertPunchRole(roleCode);
}

const bulkPunchService = {
  maxBatchSize,
  classifyItems,

  async validate(rawItems, adminId) {
    await assertPunchAccess(adminId);
    const items = normalizeItems(rawItems);
    if (!items.length) throw Object.assign(new Error('Add at least one LAN'), { statusCode: 400 });
    if (items.length > maxBatchSize()) {
      throw Object.assign(new Error(`Batch size exceeds the limit of ${maxBatchSize()}`), { statusCode: 400 });
    }
    const { rows, summary } = await classifyItems(items);
    return { summary, rows: rows.map(publicRow) };
  },

  async create(rawItems, adminId, options = {}) {
    await assertPunchAccess(adminId);
    const requestKey = options.idempotencyKey ? String(options.idempotencyKey).slice(0, 80) : null;
    if (requestKey) {
      const existing = await db.query(
        `SELECT * FROM ${TABLES.BULK_PUNCH_BATCHES} WHERE request_key = ?`,
        [requestKey]
      );
      if (existing) {
        const full = await loadBatchByCode(existing.batch_code);
        return { ...batchPayload(full), idempotentReplay: true };
      }
    }

    const items = normalizeItems(rawItems);
    if (!items.length) throw Object.assign(new Error('Add at least one LAN'), { statusCode: 400 });
    if (items.length > maxBatchSize()) {
      throw Object.assign(new Error(`Batch size exceeds the limit of ${maxBatchSize()}`), { statusCode: 400 });
    }

    const { rows } = await classifyItems(items);
    assertNoInBatchDuplicates(rows);
    const submitValidOnly = options.submitValidOnly === true;
    const invalid = rows.filter((r) => !r.ok);
    if (invalid.length && !submitValidOnly) {
      const err = new Error('Some rows are not ready. Fix them or submit only the valid rows.');
      err.statusCode = 400;
      err.details = { rows: rows.map(publicRow) };
      throw err;
    }
    const toStore = (submitValidOnly ? rows : rows.filter((r) => r.ok)).filter((r) => r.lan);
    const ready = toStore.filter((r) => r.ok);
    if (!ready.length) {
      throw Object.assign(new Error('No valid rows to punch'), { statusCode: 400 });
    }

    const batchCode = await nextBatchCode();
    const correlationId = crypto.randomBytes(8).toString('hex');
    const inserted = await db.insert(TABLES.BULK_PUNCH_BATCHES, {
      batch_code: batchCode,
      parent_batch_id: options.parentBatchId || null,
      created_by: adminId,
      request_key: requestKey,
      correlation_id: correlationId,
      status: 'READY',
      total_records: toStore.length,
      pending_records: ready.length,
      failed_records: toStore.length - ready.length,
      created_at: getDbTimestamp(),
    });

    await insertItems(inserted.insertId, batchCode, toStore);
    await refreshBatch(inserted.insertId);
    publishChunk(inserted.insertId);

    await db.insert(TABLES.ADMIN_ACTIVITY_LOGS, {
      admin_id: adminId,
      action_type: 'BULK_PUNCH_CREATED',
      target_table: TABLES.BULK_PUNCH_BATCHES,
      target_id: inserted.insertId,
      target_user_id: null,
      new_data: JSON.stringify({ batchCode, total: toStore.length, ready: ready.length, correlationId }),
      ip_address: options.ipAddress || null,
    }).catch((e) => console.error('[BulkPunch] audit failed:', e.message));

    console.log(JSON.stringify({
      event: 'bulk_punch_batches_created',
      batchId: batchCode,
      correlationId,
      total: toStore.length,
      ready: ready.length,
    }));

    const batch = await loadBatchByCode(batchCode);
    return batchPayload(batch);
  },

  async getBatch(batchCode, adminId) {
    await assertPunchAccess(adminId);
    const batch = await loadBatchByCode(batchCode);
    if (!batch) throw Object.assign(new Error('Batch not found'), { statusCode: 404 });
    return batchPayload(batch);
  },

  async getItems(batchCode, adminId, query = {}) {
    await assertPunchAccess(adminId);
    const batch = await loadBatchByCode(batchCode);
    if (!batch) throw Object.assign(new Error('Batch not found'), { statusCode: 404 });
    const page = Math.max(1, parseInt(query.page || 1, 10));
    const limit = Math.min(100, Math.max(1, parseInt(query.limit || 25, 10)));
    const offset = (page - 1) * limit;
    const status = query.status ? String(query.status).toUpperCase() : null;
    const where = ['batch_id = ?'];
    const params = [batch.id];
    if (status) {
      where.push('status = ?');
      params.push(status);
    }
    const countRow = await db.query(
      `SELECT COUNT(*) AS total FROM ${TABLES.BULK_PUNCH_ITEMS} WHERE ${where.join(' AND ')}`,
      params
    );
    const rows = await db.queryAll(
      `SELECT lan, bank_reference, disbursal_date, remark, status, error_code, error_message, retry_count, processed_at
       FROM ${TABLES.BULK_PUNCH_ITEMS}
       WHERE ${where.join(' AND ')}
       ORDER BY id
       LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );
    return {
      batchId: batch.batch_code,
      page,
      limit,
      total: Number(countRow?.total || 0),
      items: (rows || []).map((row) => ({
        lan: row.lan,
        bankReference: row.bank_reference,
        disbursalDate: row.disbursal_date,
        remark: row.remark,
        status: row.status,
        errorCode: row.error_code,
        errorMessage: row.error_message,
        retryCount: row.retry_count,
        processedAt: row.processed_at,
      })),
    };
  },

  async cancel(batchCode, adminId) {
    await assertPunchAccess(adminId);
    const batch = await loadBatchByCode(batchCode);
    if (!batch) throw Object.assign(new Error('Batch not found'), { statusCode: 404 });
    if (TERMINAL_BATCH.includes(batch.status)) {
      throw Object.assign(new Error('This batch is already finished'), { statusCode: 400 });
    }
    await db.query(
      `UPDATE ${TABLES.BULK_PUNCH_ITEMS}
       SET status = 'CANCELLED', updated_at = NOW()
       WHERE batch_id = ? AND status IN ('PENDING', 'READY', 'VALIDATING')`,
      [batch.id]
    );
    await refreshBatch(batch.id);
    const next = await loadBatchByCode(batchCode);
    return batchPayload(next);
  },

  async retryFailed(batchCode, adminId, rawItems, options = {}) {
    await assertPunchAccess(adminId);
    const batch = await loadBatchByCode(batchCode);
    if (!batch) throw Object.assign(new Error('Batch not found'), { statusCode: 404 });
    const failed = await db.queryAll(
      `SELECT lan, bank_reference, disbursal_date, remark
       FROM ${TABLES.BULK_PUNCH_ITEMS}
       WHERE batch_id = ? AND status = 'FAILED'`,
      [batch.id]
    );
    if (!failed?.length) throw Object.assign(new Error('This batch has no failed rows to retry'), { statusCode: 400 });
    const failedLans = new Set(failed.map((row) => row.lan));
    let items;
    if (Array.isArray(rawItems) && rawItems.length) {
      items = normalizeItems(rawItems).filter((row) => failedLans.has(row.lan));
      if (!items.length) throw Object.assign(new Error('Retry rows must be failed LANs from this batch'), { statusCode: 400 });
    } else {
      items = failed.map((row) => ({
        lan: row.lan,
        bankReference: row.bank_reference,
        disbursalDate: row.disbursal_date,
        remark: row.remark || '',
      }));
    }
    return this.create(items, adminId, {
      ...options,
      parentBatchId: batch.id,
      idempotencyKey: options.idempotencyKey || null,
    });
  },

  publishChunk,
  refreshBatch,
  BUSINESS_CODES,
  maxRetries,
  chunkSize,
};

module.exports = bulkPunchService;
