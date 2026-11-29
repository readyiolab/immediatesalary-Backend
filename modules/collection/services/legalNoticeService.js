const db = require('../../../config/database');
const collectionService = require('./collectionService');
const { getDbDate } = require('../../../utils/common/helpers');
const notificationService = require('../../../services/notification/notificationService');
const { generateLegalNoticePdf } = require('../../../templates/legalNoticePdf');
const TABLES = require('../../../config/tables');

const BATCH_TABLE = 'tbl_legal_notice_batches';
const NOTICE_TABLE = 'tbl_legal_notices';
const MAX_BATCH_SIZE = 50;
const PREPARE_CONCURRENCY = 5;
const STALE_BATCH_MINUTES = 10;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const activeBatches = new Set();
let workerTimer = null;
let pdfBlobColumnAvailable = true;

class EligibilityError extends Error {}

function invalidRequest(message) {
    const error = new Error(message);
    error.statusCode = 400;
    return error;
}

function toDateString(value) {
    if (!value) return '';
    if (value instanceof Date) return value.toISOString().slice(0, 10);
    return String(value).slice(0, 10);
}

function daysBetween(start, end) {
    const startMs = Date.parse(`${toDateString(start)}T00:00:00Z`);
    const endMs = Date.parse(`${toDateString(end)}T00:00:00Z`);
    return Number.isFinite(startMs) && Number.isFinite(endMs)
        ? Math.floor((endMs - startMs) / 86400000)
        : 0;
}

function normalizeNoticeSnapshot(balance, contact, asOfDate, overdueDate, flags = {}) {
    const email = String(contact.email || '').trim();
    const name = String(contact.full_name || balance.borrowerName || '').trim();
    const address = [
        contact.current_address || contact.address,
        contact.city,
        contact.state,
        contact.pincode,
    ].filter(Boolean).join(', ');
    const totalOutstanding = Number(balance.totalOutstanding);
    const principalOutstanding = Number(balance.principalOutstanding);
    const chargesOutstanding = Number(balance.penaltyOutstanding);
    const daysOverdue = daysBetween(overdueDate, asOfDate);

    if (!name) throw new EligibilityError('Borrower name is missing');
    if (!EMAIL_RE.test(email)) throw new EligibilityError('A valid customer email address is required');
    if (!address) throw new EligibilityError('Borrower address is missing');
    if (!Number.isFinite(totalOutstanding) || totalOutstanding <= 0) {
        throw new EligibilityError('No positive overdue balance is available');
    }
    if (daysOverdue < 1) throw new EligibilityError('The account is not past due');
    if (flags.customerProof) throw new EligibilityError('A customer payment proof is awaiting review');
    if (flags.approvedSettlement) {
        throw new EligibilityError('An approved settlement requires manual account review');
    }

    return {
        asOfDate,
        borrower: { name, email, address },
        loan: {
            applicationNumber: balance.applicationNumber || '',
            accountNumber: balance.loanAccountNumber || balance.applicationNumber || '',
            oldestOverdueDate: toDateString(overdueDate),
            daysOverdue,
            principalOutstanding: Math.round(principalOutstanding * 100) / 100,
            chargesOutstanding: Math.round(chargesOutstanding * 100) / 100,
            totalOutstanding: Math.round(totalOutstanding * 100) / 100,
        },
    };
}

/** Run async work over items with a fixed concurrency pool. */
async function mapWithConcurrency(items, concurrency, worker) {
    const list = Array.isArray(items) ? items : [];
    const results = new Array(list.length);
    let next = 0;
    const run = async () => {
        while (next < list.length) {
            const index = next;
            next += 1;
            results[index] = await worker(list[index], index);
        }
    };
    const pool = Math.max(1, Math.min(concurrency || 1, list.length || 1));
    await Promise.all(Array.from({ length: pool }, () => run()));
    return results;
}

function toPdfBuffer(value) {
    if (!value) return null;
    if (Buffer.isBuffer(value)) return value.length ? value : null;
    if (value instanceof Uint8Array) return value.length ? Buffer.from(value) : null;
    if (typeof value === 'string' && value.length) return Buffer.from(value, 'binary');
    return null;
}

async function storePdfBlob(noticeId, pdfBuffer) {
    if (!pdfBlobColumnAvailable || !pdfBuffer?.length) return;
    try {
        await db.update(
            NOTICE_TABLE,
            { pdf_blob: pdfBuffer, pdf_generated_at: new Date() },
            'id = ?',
            [noticeId]
        );
    } catch (err) {
        const msg = String(err.message || '');
        if (msg.includes('pdf_blob') || msg.includes('Unknown column')) {
            pdfBlobColumnAvailable = false;
            return;
        }
        console.warn(`[LegalNotice] Could not cache PDF for notice ${noticeId}:`, err.message);
    }
}

async function loadNoticeSnapshot(loanApplicationId, asOfDate = getDbDate(), assignedTo = null) {
    const params = [loanApplicationId];
    let assignedClause = '';
    if (Array.isArray(assignedTo)) {
        if (!assignedTo.length) throw new EligibilityError('This loan is outside your collection assignment');
        assignedClause = ` AND la.collection_assigned_to IN (${assignedTo.map(() => '?').join(',')})`;
        params.push(...assignedTo);
    }
    const loan = await db.query(
        `SELECT la.id, la.user_id, la.application_status,
                la.loan_account_number, la.lead_id,
                u.email AS user_email, up.personal_email,
                up.full_name, up.current_address, up.address, up.city, up.state, up.pincode
         FROM ${TABLES.LOAN_APPLICATIONS} la
         LEFT JOIN ${TABLES.USERS} u ON u.id = la.user_id
         LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = la.user_id
         WHERE la.id = ?${assignedClause}`,
        params
    );
    if (!loan) throw new EligibilityError('Loan account not found or outside your collection assignment');
    if (loan.application_status !== 'disbursed') throw new EligibilityError('Only disbursed loans can receive a notice');

    // Slim path: overdue + light eligibility checks only (no heavy getPrefill / settlement punch).
    const [overdueResult, pendingProof, approvedSettlement] = await Promise.all([
        collectionService.getOverdueRepayments({
            loanApplicationId,
            minDaysOverdue: 1,
            page: 1,
            limit: 1,
            loanLevel: true,
        }),
        db.query(
            `SELECT COUNT(*) AS count
             FROM ${TABLES.REPAYMENTS}
             WHERE loan_application_id = ?
               AND status = 'under_review'
               AND due_date < CURDATE()`,
            [loanApplicationId]
        ),
        db.query(
            `SELECT id
             FROM ${TABLES.SETTLEMENT_REQUESTS}
             WHERE loan_application_id = ? AND status = 'approved'
             ORDER BY id DESC LIMIT 1`,
            [loanApplicationId]
        ).catch(() => null),
    ]);
    const overdue = overdueResult?.repayments?.[0];
    if (!overdue) throw new EligibilityError('No past-due repayment is available');
    if (Number(pendingProof?.count || 0) > 0) {
        throw new EligibilityError('A customer payment proof is awaiting review');
    }

    const pastDueBalance = {
        applicationNumber: overdue.application_number || loan.lead_id || '',
        loanAccountNumber: loan.loan_account_number || overdue.application_number || '',
        dueDate: overdue.due_date,
        daysOverdue: overdue.days_overdue,
        principalOutstanding: overdue.unpaidBeforeFine,
        penaltyOutstanding: overdue.calculated_penalty,
        totalOutstanding: overdue.total_due_with_penalty,
    };
    const snapshot = normalizeNoticeSnapshot(
        pastDueBalance,
        {
            ...loan,
            email: loan.user_email || loan.personal_email,
        },
        asOfDate,
        overdue.due_date,
        {
            customerProof: false,
            approvedSettlement: Boolean(approvedSettlement?.id),
        }
    );
    return { snapshot, userId: Number(loan.user_id) };
}

function parseSnapshot(value) {
    if (typeof value === 'string') return JSON.parse(value);
    return value;
}

async function getBatch(batchId, adminId, canViewAll = false, visibleAdminIds = null) {
    const normalizedBatchId = Number(batchId);
    if (!Number.isSafeInteger(normalizedBatchId) || normalizedBatchId < 1) {
        throw invalidRequest('A valid notice batch ID is required');
    }
    const batch = await db.query(
        `SELECT id, created_by, sent_by, status, total_count, sent_count, failed_count, created_at, updated_at
         FROM ${BATCH_TABLE} WHERE id = ?`,
        [normalizedBatchId]
    );
    if (!batch) throw new Error('Notice batch not found');
    const allowedCreators = Array.isArray(visibleAdminIds)
        ? visibleAdminIds.map(Number)
        : [Number(adminId)];
    if (!canViewAll && !allowedCreators.includes(Number(batch.created_by))) {
        const error = new Error('You do not have access to this notice batch');
        error.statusCode = 403;
        throw error;
    }
    const notices = await db.queryAll(
        `SELECT id, loan_application_id, recipient_email, snapshot_json, status, sent_at, failure_reason
         FROM ${NOTICE_TABLE} WHERE batch_id = ? ORDER BY id ASC`,
        [normalizedBatchId]
    );
    return {
        batch,
        notices: notices.map((notice) => ({
            ...notice,
            snapshot: notice.snapshot_json ? parseSnapshot(notice.snapshot_json) : null,
        })),
    };
}

async function createBatch(loanApplicationIds, adminId, assignedTo = null) {
    if (!Array.isArray(loanApplicationIds) || loanApplicationIds.some((id) => {
        const numericId = Number(id);
        return !Number.isSafeInteger(numericId) || numericId < 1;
    })) {
        throw invalidRequest('Loan account IDs must be positive integers');
    }
    const ids = [...new Set(loanApplicationIds.map(Number))];
    if (!ids.length || ids.length > MAX_BATCH_SIZE) {
        throw invalidRequest(`Select between 1 and ${MAX_BATCH_SIZE} unique loan accounts`);
    }

    const insertBatch = await db.insert(BATCH_TABLE, {
        created_by: adminId,
        status: 'draft',
        total_count: ids.length,
        sent_count: 0,
        failed_count: 0,
    });
    const batchId = insertBatch.insertId;
    const asOfDate = getDbDate();

    // Soft-fail every per-loan error so one flaky account never aborts the whole batch (HTTP 500).
    await mapWithConcurrency(ids, PREPARE_CONCURRENCY, async (loanApplicationId) => {
        try {
            const { snapshot, userId } = await loadNoticeSnapshot(loanApplicationId, asOfDate, assignedTo);
            await db.insert(NOTICE_TABLE, {
                batch_id: batchId,
                loan_application_id: loanApplicationId,
                borrower_user_id: userId,
                recipient_email: snapshot.borrower.email,
                snapshot_json: JSON.stringify(snapshot),
                status: 'ready',
                failure_reason: null,
            });
        } catch (error) {
            console.warn(
                `[LegalNotice] Snapshot failed for loan ${loanApplicationId} in batch ${batchId}:`,
                error.message
            );
            await db.insert(NOTICE_TABLE, {
                batch_id: batchId,
                loan_application_id: loanApplicationId,
                borrower_user_id: null,
                recipient_email: null,
                snapshot_json: null,
                status: 'failed',
                failure_reason: String(error.message || 'Account is not eligible').slice(0, 500),
            });
        }
    });

    await refreshBatch(batchId);
    return getBatch(batchId, adminId);
}

async function listBatches(adminId, canViewAll = false, visibleAdminIds = null) {
    const creatorIds = Array.isArray(visibleAdminIds)
        ? [...new Set(visibleAdminIds.map(Number).filter((id) => Number.isSafeInteger(id) && id > 0))]
        : [Number(adminId)];
    const where = canViewAll
        ? ''
        : `WHERE created_by IN (${creatorIds.map(() => '?').join(',')})`;
    const params = canViewAll ? [] : creatorIds;
    if (!canViewAll && !creatorIds.length) return [];
    return db.queryAll(
        `SELECT id, status, total_count, sent_count, failed_count, created_at, updated_at
         FROM ${BATCH_TABLE} ${where}
         ORDER BY id DESC LIMIT 20`,
        params
    );
}

async function assertBatchAccess(batchId, adminId, canViewAll = false, visibleAdminIds = null) {
    const normalizedBatchId = Number(batchId);
    if (!Number.isSafeInteger(normalizedBatchId) || normalizedBatchId < 1) {
        throw invalidRequest('A valid notice batch ID is required');
    }
    const batch = await db.query(
        `SELECT id, created_by FROM ${BATCH_TABLE} WHERE id = ?`,
        [normalizedBatchId]
    );
    if (!batch) {
        const error = new Error('Notice batch not found');
        error.statusCode = 404;
        throw error;
    }
    const allowedCreators = Array.isArray(visibleAdminIds)
        ? visibleAdminIds.map(Number)
        : [Number(adminId)];
    if (!canViewAll && !allowedCreators.includes(Number(batch.created_by))) {
        const error = new Error('You do not have access to this notice batch');
        error.statusCode = 403;
        throw error;
    }
    return batch;
}

async function getOrCreateNoticePdf(notice) {
    const cached = toPdfBuffer(notice.pdf_blob);
    if (cached) return cached;
    const snapshot = notice.snapshot || (notice.snapshot_json ? parseSnapshot(notice.snapshot_json) : null);
    if (!snapshot) {
        const error = new Error('This notice is not available for download');
        error.statusCode = 404;
        throw error;
    }
    const pdf = await generateLegalNoticePdf(snapshot);
    await storePdfBlob(notice.id, pdf);
    return pdf;
}

async function getPdf(batchId, noticeId, adminId, canViewAll = false, visibleAdminIds = null) {
    const normalizedNoticeId = Number(noticeId);
    if (!Number.isSafeInteger(normalizedNoticeId) || normalizedNoticeId < 1) {
        throw invalidRequest('A valid notice ID is required');
    }
    await assertBatchAccess(batchId, adminId, canViewAll, visibleAdminIds);

    const selectCols = pdfBlobColumnAvailable
        ? 'id, loan_application_id, snapshot_json, pdf_blob, status'
        : 'id, loan_application_id, snapshot_json, status';
    let notice;
    try {
        notice = await db.query(
            `SELECT ${selectCols}
             FROM ${NOTICE_TABLE}
             WHERE batch_id = ? AND id = ?
             LIMIT 1`,
            [Number(batchId), normalizedNoticeId]
        );
    } catch (err) {
        if (String(err.message || '').includes('pdf_blob')) {
            pdfBlobColumnAvailable = false;
            notice = await db.query(
                `SELECT id, loan_application_id, snapshot_json, status
                 FROM ${NOTICE_TABLE}
                 WHERE batch_id = ? AND id = ?
                 LIMIT 1`,
                [Number(batchId), normalizedNoticeId]
            );
        } else {
            throw err;
        }
    }

    if (!notice || !['ready', 'sent', 'failed'].includes(notice.status)) {
        const error = new Error('This notice is not available for download');
        error.statusCode = 404;
        throw error;
    }
    notice.snapshot = notice.snapshot_json ? parseSnapshot(notice.snapshot_json) : null;
    if (!notice.snapshot) {
        const error = new Error('This notice is not available for download');
        error.statusCode = 404;
        throw error;
    }

    let pdf;
    try {
        pdf = await getOrCreateNoticePdf(notice);
    } catch (err) {
        err.statusCode = err.statusCode || 503;
        throw err;
    }

    await db.update(
        NOTICE_TABLE,
        { downloaded_by: adminId, downloaded_at: new Date() },
        'id = ?',
        [normalizedNoticeId]
    );
    return {
        pdf,
        filename: `Legal_Notice_${String(notice.snapshot.loan.accountNumber || notice.loan_application_id)
            .replace(/[^a-z0-9_-]/gi, '_')}.pdf`,
    };
}

async function refreshBatch(batchId) {
    const counts = await db.query(
        `SELECT COUNT(*) AS total_count,
                SUM(status = 'sent') AS sent_count,
                SUM(status IN ('failed', 'stale')) AS failed_count,
                SUM(status IN ('queued', 'processing')) AS active_count
         FROM ${NOTICE_TABLE} WHERE batch_id = ?`,
        [batchId]
    );
    const current = await db.query(`SELECT status FROM ${BATCH_TABLE} WHERE id = ?`, [batchId]);
    const activeCount = Number(counts?.active_count || 0);
    const status = current?.status === 'draft'
        ? 'draft'
        : (activeCount > 0
            ? 'processing'
            : (Number(counts?.failed_count || 0) > 0 ? 'completed_with_errors' : 'completed'));
    await db.update(
        BATCH_TABLE,
        {
            total_count: Number(counts?.total_count || 0),
            sent_count: Number(counts?.sent_count || 0),
            failed_count: Number(counts?.failed_count || 0),
            status,
        },
        'id = ?',
        [batchId]
    );
}

async function processBatch(batchId) {
    if (activeBatches.has(Number(batchId))) return;
    activeBatches.add(Number(batchId));
    try {
        const claimed = await db.update(
            BATCH_TABLE,
            { status: 'processing' },
            `id = ? AND (
                status = ?
                OR (status = ? AND updated_at < DATE_SUB(NOW(), INTERVAL ${STALE_BATCH_MINUTES} MINUTE))
            )`,
            [batchId, 'queued', 'processing']
        );
        if (!claimed?.affected_rows) return;

        await db.update(
            NOTICE_TABLE,
            {
                status: 'failed',
                failure_reason: 'Worker restarted during delivery; verify email logs before any manual resend.',
            },
            'batch_id = ? AND status = ?',
            [batchId, 'processing']
        );

        while (true) {
            const noticeSelect = pdfBlobColumnAvailable
                ? 'id, loan_application_id, recipient_email, snapshot_json, pdf_blob'
                : 'id, loan_application_id, recipient_email, snapshot_json';
            let notice;
            try {
                notice = await db.query(
                    `SELECT ${noticeSelect}
                     FROM ${NOTICE_TABLE}
                     WHERE batch_id = ? AND status = 'queued'
                     ORDER BY id ASC LIMIT 1`,
                    [batchId]
                );
            } catch (err) {
                if (String(err.message || '').includes('pdf_blob')) {
                    pdfBlobColumnAvailable = false;
                    notice = await db.query(
                        `SELECT id, loan_application_id, recipient_email, snapshot_json
                         FROM ${NOTICE_TABLE}
                         WHERE batch_id = ? AND status = 'queued'
                         ORDER BY id ASC LIMIT 1`,
                        [batchId]
                    );
                } else {
                    throw err;
                }
            }
            if (!notice) break;
            const lock = await db.update(
                NOTICE_TABLE,
                { status: 'processing' },
                'id = ? AND status = ?',
                [notice.id, 'queued']
            );
            if (!lock?.affected_rows) continue;

            let original;
            try {
                const snapshot = parseSnapshot(notice.snapshot_json);
                const { snapshot: current } = await loadNoticeSnapshot(notice.loan_application_id);
                const recipientChanged = current.borrower.email.toLowerCase() !== String(notice.recipient_email).toLowerCase();
                const borrowerChanged = JSON.stringify(current.borrower) !== JSON.stringify(snapshot.borrower);
                const loanChanged = JSON.stringify(current.loan) !== JSON.stringify(snapshot.loan);
                if (recipientChanged || borrowerChanged || loanChanged) {
                    await db.update(
                        NOTICE_TABLE,
                        {
                            status: 'stale',
                            failure_reason: 'Account details changed after preview; generate a fresh notice batch.',
                            ...(pdfBlobColumnAvailable ? { pdf_blob: null, pdf_generated_at: null } : {}),
                        },
                        'id = ?',
                        [notice.id]
                    );
                    continue;
                }

                original = current;
            } catch (error) {
                await db.update(
                    NOTICE_TABLE,
                    {
                        status: error instanceof EligibilityError ? 'stale' : 'failed',
                        failure_reason: String(error.message || 'Account revalidation failed').slice(0, 500),
                    },
                    'id = ?',
                    [notice.id]
                );
                console.error(`[LegalNotice] Revalidation failed for notice ${notice.id}:`, error.message);
                await refreshBatch(batchId);
                continue;
            }

            let result;
            try {
                const pdf = await getOrCreateNoticePdf({
                    id: notice.id,
                    pdf_blob: notice.pdf_blob,
                    snapshot: original,
                });
                result = await notificationService.sendLegalNoticePdf(
                    original.borrower.email,
                    original.borrower.name,
                    original.loan.accountNumber,
                    pdf
                );
            } catch (error) {
                await db.update(
                    NOTICE_TABLE,
                    {
                        status: 'failed',
                        failure_reason: String(error.message || 'Notice delivery failed').slice(0, 500),
                    },
                    'id = ?',
                    [notice.id]
                );
                console.error(`[LegalNotice] Delivery failed for notice ${notice.id}:`, error.message);
                await refreshBatch(batchId);
                continue;
            }
            await db.update(
                NOTICE_TABLE,
                {
                    status: 'sent',
                    sent_at: new Date(),
                    message_id: result.messageId || null,
                    failure_reason: null,
                },
                'id = ?',
                [notice.id]
            );
            await refreshBatch(batchId);
        }
        await refreshBatch(batchId);
    } finally {
        activeBatches.delete(Number(batchId));
    }
}

async function requestSend(batchId, adminId, canViewAll = false, confirmed = false) {
    if (confirmed !== true) throw new Error('Explicit confirmation is required before sending');
    await getBatch(batchId, adminId, canViewAll);
    const readyCount = await db.query(
        `SELECT COUNT(*) AS count FROM ${NOTICE_TABLE} WHERE batch_id = ? AND status = 'ready'`,
        [batchId]
    );
    if (!Number(readyCount?.count || 0)) throw new Error('This batch has no valid notices to send');
    const ready = await db.update(
        NOTICE_TABLE,
        { status: 'queued' },
        'batch_id = ? AND status = ?',
        [batchId, 'ready']
    );
    if (!ready?.affected_rows) throw new Error('This batch has no valid notices to send');
    const queued = await db.update(
        BATCH_TABLE,
        { status: 'queued', sent_by: adminId },
        'id = ? AND status = ?',
        [batchId, 'draft']
    );
    if (!queued?.affected_rows) {
        await db.update(
            NOTICE_TABLE,
            { status: 'ready' },
            'batch_id = ? AND status = ?',
            [batchId, 'queued']
        );
        throw new Error('This batch is already sent, queued, or unavailable');
    }
    setImmediate(() => {
        processBatch(batchId).catch((error) => {
            console.error(`[LegalNotice] Batch ${batchId} processing failed:`, error.message);
        });
    });
    return getBatch(batchId, adminId, canViewAll);
}

function startWorker() {
    if (workerTimer) return;
    const poll = async () => {
        const batches = await db.queryAll(
            `SELECT id FROM ${BATCH_TABLE}
             WHERE status = 'queued'
                OR (status = 'processing' AND updated_at < DATE_SUB(NOW(), INTERVAL ${STALE_BATCH_MINUTES} MINUTE))
             ORDER BY id ASC LIMIT 5`
        );
        for (const batch of batches) {
            processBatch(batch.id).catch((error) => {
                console.error(`[LegalNotice] Batch ${batch.id} processing failed:`, error.message);
            });
        }
    };
    workerTimer = setInterval(() => {
        poll().catch((error) => console.error('[LegalNotice] Queue poll failed:', error.message));
    }, 5000);
    if (typeof workerTimer.unref === 'function') workerTimer.unref();
    poll().catch((error) => console.error('[LegalNotice] Queue startup failed:', error.message));
}

async function getEligibleLoans({ page = 1, limit = 25, search = '', assignedTo = null } = {}) {
    const safePage = Math.max(1, Number.parseInt(page, 10) || 1);
    const safeLimit = Math.min(50, Math.max(1, Number.parseInt(limit, 10) || 25));
    const result = await collectionService.getOverdueRepayments({
        page: safePage,
        limit: safeLimit,
        minDaysOverdue: 1,
        search: String(search || '').trim().slice(0, 100),
        assignedTo,
        loanLevel: true,
    });
    return result;
}

module.exports = {
    MAX_BATCH_SIZE,
    getEligibleLoans,
    createBatch,
    listBatches,
    getBatch,
    getPdf,
    requestSend,
    startWorker,
};
