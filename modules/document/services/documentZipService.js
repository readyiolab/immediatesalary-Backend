/**
 * Build a ZIP of all downloadable application documents.
 * Streams original storage bytes only — never decrypts or regenerates PDFs.
 */
// archiver@5 is CJS; keep a resolver so ESM namespaces from newer installs still work.
function loadArchiver() {
  const archiverModule = require('archiver');
  const factory =
    typeof archiverModule === 'function'
      ? archiverModule
      : archiverModule && typeof archiverModule.default === 'function'
        ? archiverModule.default
        : null;
  if (typeof factory !== 'function') {
    throw new Error('archiver package did not export a callable factory');
  }
  return factory;
}
const archiver = loadArchiver();
const axios = require('axios');
const fs = require('fs');
const path = require('path');
const db = require('../../../config/database');
const TABLES = require('../../../config/tables');
const s3Service = require('../../../services/infra/s3Service');
const { resolveApplicationRef } = require('../../../utils/loan/resolveApplicationRef');
const { publicLoanRef } = require('../../../utils/identity/customerIdentity');
const { withRetry } = require('../../../utils/infra/retry');

const UUID_SUFFIX_RE =
  /-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\.[^.]+)$/i;

const IDENTITY_PROOF_TYPES = new Set(['aadhaar_front', 'aadhaar_back', 'pan_front', 'pan_card']);

function sanitizeZipName(name) {
  const base = String(name || 'file')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  return base.length > 0 ? base.slice(0, 180) : 'file';
}

function extensionFromUrlOrMime(url, mimeHint, fallbackExt = 'bin') {
  const fromUrl = (() => {
    try {
      const pathname = decodeURIComponent(new URL(url).pathname);
      const ext = path.extname(pathname).replace(/^\./, '').toLowerCase();
      if (ext && ext.length <= 8) return ext;
    } catch {
      /* ignore */
    }
    return null;
  })();
  if (fromUrl) return fromUrl;

  const mime = String(mimeHint || '').toLowerCase();
  const map = {
    'application/pdf': 'pdf',
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'video/mp4': 'mp4',
    'video/webm': 'webm',
    'video/quicktime': 'mov',
  };
  return map[mime] || fallbackExt;
}

function recoverOriginalFileName(url, fallbackBase, mimeHint) {
  const ext = extensionFromUrlOrMime(url, mimeHint, 'bin');
  const fallback = sanitizeZipName(
    fallbackBase.includes('.') ? fallbackBase : `${fallbackBase}.${ext}`
  );

  if (!url || typeof url !== 'string') return fallback;

  try {
    let pathname = url;
    try {
      pathname = decodeURIComponent(new URL(url).pathname);
    } catch {
      pathname = url.split('?')[0];
    }
    const base = path.basename(pathname);
    if (!base || base === '/' || base === '.') return fallback;

    const recovered = base.replace(UUID_SUFFIX_RE, '$1');
    const name = sanitizeZipName(recovered || base);
    if (!path.extname(name) && ext) return `${name}.${ext}`;
    return name;
  } catch {
    return fallback;
  }
}

function uniqueName(used, folder, fileName) {
  const key = `${folder}/${fileName}`.toLowerCase();
  if (!used.has(key)) {
    used.add(key);
    return fileName;
  }
  const ext = path.extname(fileName);
  const stem = path.basename(fileName, ext) || 'file';
  let i = 2;
  while (used.has(`${folder}/${stem}_${i}${ext}`.toLowerCase())) i += 1;
  const next = `${stem}_${i}${ext}`;
  used.add(`${folder}/${next}`.toLowerCase());
  return next;
}

/** Already-compressed / password-sensitive types — ZIP STORE (no deflate). */
const STORE_EXT_RE = /\.(pdf|jpe?g|png|webp|gif|mp4|webm|mov)(\?|$)/i;

function shouldStoreEntry(fileName, url) {
  return STORE_EXT_RE.test(fileName || '') || STORE_EXT_RE.test(url || '');
}

const FETCH_CONCURRENCY = 6;

/**
 * Map items with a fixed concurrency limit; results keep input order.
 * @template T, R
 * @param {T[]} items
 * @param {number} limit
 * @param {(item: T, index: number) => Promise<R>} fn
 * @returns {Promise<R[]>}
 */
async function mapWithConcurrency(items, limit, fn) {
  const n = items.length;
  const results = new Array(n);
  if (n === 0) return results;

  const concurrency = Math.max(1, Math.min(limit, n));
  let nextIndex = 0;

  async function worker() {
    while (true) {
      const i = nextIndex;
      nextIndex += 1;
      if (i >= n) return;
      results[i] = await fn(items[i], i);
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return results;
}

function pushEntry(entries, used, { folder, url, preferredName, mimeHint, fallbackBase }) {
  if (!url || typeof url !== 'string' || url === 'undefined' || url === 'null') return;
  const rawName = preferredName
    ? sanitizeZipName(
        preferredName.includes('.')
          ? preferredName
          : `${preferredName}.${extensionFromUrlOrMime(url, mimeHint, 'bin')}`
      )
    : recoverOriginalFileName(url, fallbackBase, mimeHint);
  const fileName = uniqueName(used, folder, rawName);
  entries.push({ folder, fileName, url });
}

async function collectDocumentEntries(applicationId) {
  const app = await db.query(
    `SELECT id, user_id, lead_id, loan_account_number, application_status, video_declaration_url, noc_url, settlement_letter_url
     FROM ${TABLES.LOAN_APPLICATIONS}
     WHERE id = ?`,
    [applicationId]
  );
  if (!app) {
    const err = new Error('Application not found');
    err.statusCode = 404;
    throw err;
  }

  const appNumber = publicLoanRef(app) || `APP-${app.id}`;
  const used = new Set();
  const entries = [];

  const [residenceProofs, bankStatements, salarySlips, esignDocs, otherDocuments, selfie] =
    await Promise.all([
      db.selectAll(
        TABLES.RESIDENCE_PROOFS,
        'id, document_type, document_url, file_format',
        'loan_application_id = ?',
        [applicationId],
        'ORDER BY created_at DESC'
      ),
      db.selectAll(
        TABLES.BANK_STATEMENTS,
        'id, statement_url, file_format, fetch_type',
        'loan_application_id = ?',
        [applicationId],
        'ORDER BY created_at DESC'
      ),
      db.selectAll(
        'tbl_salary_slips',
        'id, file_url, file_format, month_tag',
        'loan_application_id = ?',
        [applicationId],
        'ORDER BY created_at DESC'
      ),
      db.selectAll(
        TABLES.ESIGN_DOCUMENTS,
        'id, document_type, signed_document_url, document_url',
        'loan_application_id = ?',
        [applicationId],
        'ORDER BY created_at DESC'
      ),
      db
        .selectAll(
          TABLES.APPLICATION_OTHER_DOCUMENTS,
          'id, document_label, document_url, file_format',
          'loan_application_id = ?',
          [applicationId],
          'ORDER BY created_at DESC'
        )
        .catch(() => []),
      db
        .query(
          `SELECT selfie_url FROM ${TABLES.SELFIE_UPLOADS}
           WHERE user_id = ? ORDER BY id DESC LIMIT 1`,
          [app.user_id]
        )
        .catch(() => null),
    ]);

  // Identity
  if (selfie?.selfie_url) {
    pushEntry(entries, used, {
      folder: 'identity',
      url: selfie.selfie_url,
      fallbackBase: 'selfie',
      mimeHint: 'image/jpeg',
    });
  }

  (residenceProofs || []).forEach((doc, i) => {
    const type = String(doc.document_type || '').toLowerCase();
    if (!IDENTITY_PROOF_TYPES.has(type)) return;
    pushEntry(entries, used, {
      folder: 'identity',
      url: doc.document_url,
      fallbackBase: type || `identity_${i + 1}`,
      mimeHint: doc.file_format,
    });
  });

  if (app.video_declaration_url) {
    pushEntry(entries, used, {
      folder: 'identity',
      url: app.video_declaration_url,
      fallbackBase: 'video_declaration',
      mimeHint: 'video/mp4',
    });
  }

  // Bank statements (uploaded PDFs only — AA rows have no statement_url)
  (bankStatements || []).forEach((doc, i) => {
    pushEntry(entries, used, {
      folder: 'bank_statements',
      url: doc.statement_url,
      fallbackBase: `bank_statement_${i + 1}`,
      mimeHint: doc.file_format || 'application/pdf',
    });
  });

  // Employment
  (salarySlips || []).forEach((doc, i) => {
    pushEntry(entries, used, {
      folder: 'employment',
      url: doc.file_url,
      fallbackBase: doc.month_tag ? `employment_${doc.month_tag}` : `employment_${i + 1}`,
      mimeHint: doc.file_format,
    });
  });

  // Address proof (non-identity residence docs)
  (residenceProofs || []).forEach((doc, i) => {
    const type = String(doc.document_type || '').toLowerCase();
    if (IDENTITY_PROOF_TYPES.has(type)) return;
    pushEntry(entries, used, {
      folder: 'address_proof',
      url: doc.document_url,
      fallbackBase: type || `address_proof_${i + 1}`,
      mimeHint: doc.file_format,
    });
  });

  // Other documents — prefer document_label
  (otherDocuments || []).forEach((doc, i) => {
    const label = (doc.document_label || '').trim();
    pushEntry(entries, used, {
      folder: 'other',
      url: doc.document_url,
      preferredName: label || null,
      fallbackBase: label || `other_document_${i + 1}`,
      mimeHint: doc.file_format,
    });
  });

  // Agreements / e-sign
  (esignDocs || []).forEach((doc, i) => {
    const url = doc.signed_document_url || doc.document_url;
    const type = String(doc.document_type || 'agreement').replace(/[^\w.-]+/g, '_');
    pushEntry(entries, used, {
      folder: 'agreements',
      url,
      fallbackBase: type || `agreement_${i + 1}`,
      mimeHint: 'application/pdf',
    });
  });

  if (app.application_status !== 'settlement_closed' && app.noc_url) {
    pushEntry(entries, used, {
      folder: 'agreements',
      url: app.noc_url,
      fallbackBase: 'noc',
      mimeHint: 'application/pdf',
    });
  }

  if (app.application_status === 'settlement_closed' && app.settlement_letter_url) {
    pushEntry(entries, used, {
      folder: 'agreements',
      url: app.settlement_letter_url,
      fallbackBase: 'settlement_letter',
      mimeHint: 'application/pdf',
    });
  }

  return { app, appNumber, entries };
}

/**
 * Lightweight bounded semaphore for direct-stream ZIP generation.
 * The queued ZIP worker has its own single-message concurrency limit.
 */
class BoundedSemaphore {
  constructor(maxConcurrency = 1, maxQueue = 5) {
    this.max = maxConcurrency;
    this.maxQueue = maxQueue;
    this.current = 0;
    this.queue = [];
  }

  async acquire(timeoutMs = 60000) {
    if (this.current < this.max) {
      this.current += 1;
      let released = false;
      return () => {
        if (!released) {
          released = true;
          this.release();
        }
      };
    }

    if (this.queue.length >= this.maxQueue) {
      const err = new Error('Too many document archive requests in queue. Please wait and try again.');
      err.statusCode = 429;
      throw err;
    }

    return new Promise((resolve, reject) => {
      let timer = null;

      const item = {
        resolve: () => {
          if (timer) clearTimeout(timer);
          this.current += 1;
          let released = false;
          resolve(() => {
            if (!released) {
              released = true;
              this.release();
            }
          });
        },
        reject: (err) => {
          if (timer) clearTimeout(timer);
          reject(err);
        },
      };

      timer = setTimeout(() => {
        const idx = this.queue.indexOf(item);
        if (idx !== -1) {
          this.queue.splice(idx, 1);
        }
        const err = new Error(
          'Timed out waiting for another document archive to complete. Please try again.'
        );
        err.statusCode = 429;
        reject(err);
      }, timeoutMs);

      this.queue.push(item);
    });
  }

  release() {
    this.current = Math.max(0, this.current - 1);
    if (this.queue.length > 0 && this.current < this.max) {
      const next = this.queue.shift();
      next.resolve();
    }
  }
}

// Direct-stream requests: 1 concurrent ZIP build, max 5 queued.
const zipGenerationSemaphore = new BoundedSemaphore(1, 5);

/**
 * Open a readable stream for a document without buffering entire file in memory.
 * @param {object} entry
 * @param {AbortSignal} [signal]
 * @returns {Promise<import('stream').Readable>}
 */
async function getEntryStream(entry, signal) {
  if (s3Service.isS3Url(entry.url)) {
    const s3Object = await withRetry(
      () => s3Service.getObjectStream(entry.url),
      { maxAttempts: 3, context: 'DocumentZip:S3Stream' }
    );
    if (!s3Object || !s3Object.stream) {
      throw new Error(`Empty S3 stream for: ${entry.fileName}`);
    }
    return s3Object.stream;
  }

  const response = await withRetry(
    () =>
      axios.get(entry.url, {
        responseType: 'stream',
        timeout: 30000,
        headers: { Accept: '*/*' },
        signal,
      }),
    { maxAttempts: 3, context: 'DocumentZip:HttpStream' }
  );

  if (!response || !response.data) {
    throw new Error(`Empty HTTP response stream for: ${entry.fileName}`);
  }
  return response.data;
}

/**
 * Append a readable stream to the archiver and resolve when this specific entry is written.
 * This guarantees zero memory accumulation by processing entries one at a time.
 */
function appendEntryStream(archive, stream, zipPath, shouldStore) {
  return new Promise((resolve, reject) => {
    let settled = false;

    const onEntry = (entry) => {
      if (entry.name === zipPath) {
        cleanup();
        settled = true;
        resolve();
      }
    };

    const onError = (err) => {
      if (settled) return;
      cleanup();
      settled = true;
      reject(err);
    };

    function cleanup() {
      archive.removeListener('entry', onEntry);
      archive.removeListener('error', onError);
      if (stream && typeof stream.removeListener === 'function') {
        stream.removeListener('error', onError);
      }
    }

    archive.on('entry', onEntry);
    archive.on('error', onError);
    if (stream && typeof stream.on === 'function') {
      stream.on('error', onError);
    }

    try {
      archive.append(stream, {
        name: zipPath,
        store: shouldStore,
      });
    } catch (err) {
      onError(err);
    }
  });
}

/**
 * Legacy buffer fetcher preserved for backward compatibility and test suites.
 * @returns {Promise<Buffer>}
 */
async function fetchEntryBytes(entry) {
  if (s3Service.isS3Url(entry.url)) {
    const s3Object = await withRetry(
      () => s3Service.getObjectBuffer(entry.url),
      { maxAttempts: 3, context: 'DocumentZip:S3Buffer' }
    );
    const buffer = s3Object.buffer;
    if (!buffer || buffer.length === 0) {
      throw new Error(`Empty document: ${entry.fileName}`);
    }
    return buffer;
  }

  const response = await withRetry(
    () =>
      axios.get(entry.url, {
        responseType: 'arraybuffer',
        timeout: 60000,
        headers: { Accept: '*/*' },
      }),
    { maxAttempts: 3, context: 'DocumentZip:HttpFetch' }
  );

  const buffer = Buffer.from(response.data || []);
  if (buffer.length === 0) {
    throw new Error(`Empty document: ${entry.fileName}`);
  }
  return buffer;
}

/**
 * Stream a ZIP of all application documents to an HTTP response.
 * Uses pure stream pass-through (zero in-memory buffering) with concurrency limit
 * and client disconnect detection to eliminate OOM risks.
 *
 * @param {string|number} applicationRef - Public ref or internal id
 * @param {import('express').Response} res
 * @param {{ alreadyResolved?: boolean }} [options] - Skip resolve when id is already resolved
 * @returns {Promise<{ appNumber: string, fileCount: number, userId: * }>}
 */
async function streamApplicationDocumentsZip(applicationRef, res, options = {}) {
  let applicationId;
  if (options.alreadyResolved) {
    applicationId = Number(applicationRef);
    if (!Number.isFinite(applicationId) || applicationId <= 0) {
      const e = new Error('Application not found');
      e.statusCode = 404;
      throw e;
    }
  } else {
    try {
      applicationId = await resolveApplicationRef(applicationRef);
    } catch (err) {
      if (err && err.message === 'Application not found') {
        const e = new Error('Application not found');
        e.statusCode = 404;
        throw e;
      }
      throw err;
    }
  }

  const { app, appNumber, entries } = await collectDocumentEntries(applicationId);
  if (!entries.length) {
    const err = new Error('No downloadable documents found for this application');
    err.statusCode = 404;
    throw err;
  }

  const safeAppNumber = sanitizeZipName(appNumber || `APP-${app.id}`);
  const rootFolder = `${safeAppNumber}_documents`;
  const zipFileName = `${safeAppNumber}_documents.zip`;

  // Acquire concurrency slot to protect instance memory (max 1 concurrent, queue up to 5)
  const releaseLock = await zipGenerationSemaphore.acquire(60000);
  const abortController = new AbortController();

  const onClientClose = () => {
    if (!res.writableEnded) {
      console.warn(`[DocumentZip] Client closed connection early for ${safeAppNumber}. Aborting archive.`);
      abortController.abort();
      try {
        archive.abort();
      } catch (_) {}
    }
  };

  // Most entries use STORE; low deflate level for the few that do compress
  const archive = archiver('zip', { zlib: { level: 1 } });

  try {
    res.on('close', onClientClose);

    archive.on('error', (err) => {
      console.error('Document ZIP archive error:', err.message);
      if (!res.headersSent) {
        res.status(500).json({ success: false, message: 'Failed to build document ZIP' });
      } else {
        res.destroy(err);
      }
    });

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${zipFileName}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    archive.pipe(res);

    let attachedCount = 0;

    // Stream entries sequentially directly into archive — zero full-file buffering
    for (const entry of entries) {
      if (abortController.signal.aborted) {
        break;
      }

      const zipPath = `${rootFolder}/${entry.folder}/${entry.fileName}`;
      const shouldStore = shouldStoreEntry(entry.fileName, entry.url);

      try {
        const entryStream = await getEntryStream(entry, abortController.signal);
        await appendEntryStream(archive, entryStream, zipPath, shouldStore);
        attachedCount += 1;
      } catch (err) {
        console.error(
          `Skipping document in ZIP (${entry.fileName}):`,
          err?.message || 'stream error'
        );
      }
    }

    if (!abortController.signal.aborted) {
      await archive.finalize();
    }

    return { appNumber: safeAppNumber, fileCount: attachedCount, userId: app.user_id };
  } finally {
    res.removeListener('close', onClientClose);
    releaseLock();
  }
}

/**
 * Write the application ZIP to disk. At most two storage reads are in flight.
 * @param {number} applicationId
 * @param {string} filePath
 * @returns {Promise<{ fileName: string, fileCount: number }>}
 */
async function writeApplicationDocumentsZip(applicationId, filePath) {
  const startedAt = Date.now();
  const collectionStartedAt = startedAt;
  const { app, appNumber, entries } = await collectDocumentEntries(applicationId);
  const collectedAt = Date.now();
  if (!entries.length) {
    const err = new Error('No downloadable documents found for this application');
    err.statusCode = 404;
    throw err;
  }

  const safeAppNumber = sanitizeZipName(appNumber || `APP-${app.id}`);
  const rootFolder = `${safeAppNumber}_documents`;
  const zipFileName = `${safeAppNumber}_documents.zip`;
  const buildStartedAt = Date.now();
  const archive = archiver('zip', { zlib: { level: 1 } });
  const abortController = new AbortController();

  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const output = fs.createWriteStream(filePath);

  const finished = new Promise((resolve, reject) => {
    output.on('close', resolve);
    output.on('error', reject);
    archive.on('error', reject);
  });
  finished.catch(() => {});

  try {
    archive.pipe(output);
    let attachedCount = 0;
    let pending = fetchZipEntry(entries[0], abortController.signal);

    for (let i = 0; i < entries.length; i += 1) {
      const next = i + 1 < entries.length
        ? fetchZipEntry(entries[i + 1], abortController.signal)
        : null;
      const current = await pending;
      pending = next;
      if (!current || current.err || !current.stream) {
        console.error(
          `Skipping document in ZIP (${current?.entry?.fileName || 'file'}):`,
          current?.err?.message || 'stream error'
        );
        continue;
      }
      const zipPath = `${rootFolder}/${current.entry.folder}/${current.entry.fileName}`;
      const shouldStore = shouldStoreEntry(current.entry.fileName, current.entry.url);
      try {
        await appendEntryStream(archive, current.stream, zipPath, shouldStore);
        attachedCount += 1;
      } catch (err) {
        console.error(
          `Skipping document in ZIP (${current.entry.fileName}):`,
          err?.message || 'stream error'
        );
      }
    }

    if (attachedCount === 0) {
      const err = new Error('No downloadable documents found for this application');
      err.statusCode = 404;
      throw err;
    }

    await archive.finalize();
    await finished;
    const finishedAt = Date.now();
    const zipBytes = fs.statSync(filePath).size;
    console.info('[DocumentZip] Build completed', JSON.stringify({
      applicationId: Number(applicationId),
      fileCount: attachedCount,
      zipBytes,
      collectionMs: collectedAt - collectionStartedAt,
      buildMs: finishedAt - buildStartedAt,
      totalMs: finishedAt - startedAt,
    }));
    return { fileName: zipFileName, fileCount: attachedCount };
  } catch (err) {
    abortController.abort();
    try { archive.abort(); } catch (_) { /* already closed */ }
    try { output.destroy(); } catch (_) { /* already closed */ }
    try { fs.unlinkSync(filePath); } catch (_) { /* partial file */ }
    throw err;
  }
}

function fetchZipEntry(entry, signal) {
  if (!entry) return Promise.resolve(null);
  return getEntryStream(entry, signal)
    .then((stream) => ({ entry, stream }))
    .catch((err) => ({ entry, err }));
}

module.exports = {
  streamApplicationDocumentsZip,
  writeApplicationDocumentsZip,
  collectDocumentEntries,
  recoverOriginalFileName,
  shouldStoreEntry,
  mapWithConcurrency,
  fetchEntryBytes,
  FETCH_CONCURRENCY,
};
