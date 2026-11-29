const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const XLSX = require('xlsx');
const db = require('../../../../config/database');
const TABLES = require('../../../../config/tables');
const collectionService = require('../../../collection/services/collectionService');
const {
    normalizeUtr,
    assertUtrNotUsed,
    verifyRepaymentPaid,
} = require('../../../loan/services/repayment/repaymentVerificationService');
const { publicLoanRef } = require('../../../../utils/identity/customerIdentity');

const MAX_RECONCILE_ROWS = 10000;
const ASYNC_ROW_THRESHOLD = 2000;
const ITEM_INSERT_CHUNK = 200;
const UPLOAD_DIR = path.join(__dirname, '../../../uploads/reconciliation');

const HIGH_CONFIDENCE_MATCH_TYPES = new Set(['ID', 'UTR_SUBSTRING']);

const HEADER_KEYWORDS = [
    'date', 'narration', 'description', 'particulars', 'amount',
    'debit', 'credit', 'withdrawal', 'deposit', 'remarks', 'ref', 'utr', 'value',
];

const ensureUploadDir = () => {
    if (!fs.existsSync(UPLOAD_DIR)) {
        fs.mkdirSync(UPLOAD_DIR, { recursive: true });
    }
};

const hashBuffer = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');

const scoreHeaderRow = (row = []) => {
    const rowText = row.map((cell) => String(cell || '').toLowerCase()).join(' ');
    return HEADER_KEYWORDS.filter((keyword) => rowText.includes(keyword)).length;
};

const sheetToDataRows = (worksheet) => {
    const matrix = XLSX.utils.sheet_to_json(worksheet, {
        header: 1,
        defval: '',
        blankrows: false,
        raw: false,
    });

    if (!matrix.length) return [];

    let headerRowIndex = 0;
    let bestScore = 0;
    for (let i = 0; i < Math.min(matrix.length, 25); i++) {
        const score = scoreHeaderRow(matrix[i]);
        if (score > bestScore) {
            bestScore = score;
            headerRowIndex = i;
        }
    }

    const headers = (matrix[headerRowIndex] || []).map((cell, idx) => {
        const label = String(cell || '').trim();
        return label || `Column_${idx + 1}`;
    });

    const rows = [];
    for (let i = headerRowIndex + 1; i < matrix.length; i++) {
        const row = matrix[i] || [];
        if (row.every((cell) => String(cell || '').trim() === '')) continue;

        const obj = {};
        headers.forEach((header, idx) => {
            obj[header] = row[idx] !== undefined && row[idx] !== null ? row[idx] : '';
        });
        rows.push(obj);
    }

    return rows;
};

const parseStatementBuffer = (buffer, originalname = '') => {
    const filename = String(originalname || '').toLowerCase();
    const isCsv = filename.endsWith('.csv');
    const workbook = isCsv
        ? XLSX.read(buffer.toString('utf8').replace(/^\uFEFF/, ''), { type: 'string' })
        : XLSX.read(buffer, { type: 'buffer', cellDates: true });

    let rows = [];
    let sheetName = workbook.SheetNames[0] || null;

    for (const name of workbook.SheetNames) {
        const sheetRows = sheetToDataRows(workbook.Sheets[name]);
        if (sheetRows.length > rows.length) {
            rows = sheetRows;
            sheetName = name;
        }
    }

    return { rows, sheetName };
};

const findColumn = (headers, keywords) =>
    headers.find((header) => keywords.some((keyword) => header.toLowerCase().includes(keyword.toLowerCase())));

const parseAmount = (value) => {
    if (value === null || value === undefined || value === '') return 0;
    const cleaned = String(value).replace(/,/g, '').replace(/[^\d.-]/g, '');
    const parsed = parseFloat(cleaned);
    return Number.isFinite(parsed) ? parsed : 0;
};

const getCreditAmount = (row, creditCol, debitCol, amountCol, typeCol) => {
    if (creditCol) {
        const credit = parseAmount(row[creditCol]);
        if (credit > 0) return credit;
    }

    if (debitCol && creditCol) {
        const debit = parseAmount(row[debitCol]);
        if (debit > 0) return 0;
    }

    if (typeCol) {
        const type = String(row[typeCol]).toLowerCase();
        if (type.includes('dr') || type.includes('debit') || type.includes('withdrawal')) return 0;
    }

    if (amountCol) {
        const amount = parseAmount(row[amountCol]);
        return amount > 0 ? amount : 0;
    }

    return 0;
};

const amountKey = (value) => Math.round(Number(value) || 0);

const buildRepaymentIndex = (openRepayments = []) => {
    const rows = Array.isArray(openRepayments) ? openRepayments : [];
    const byId = new Map();
    const byAppNumber = new Map();
    const byUtr = new Map();
    const byAmount = new Map();

    for (const repayment of rows) {
        byId.set(repayment.id, repayment);

        const refs = [
            repayment.lead_id,
            repayment.loan_account_number,
            publicLoanRef(repayment),
        ]
            .map((v) => String(v || '').toUpperCase())
            .filter(Boolean);
        for (const ref of [...new Set(refs)]) {
            if (!byAppNumber.has(ref)) byAppNumber.set(ref, []);
            byAppNumber.get(ref).push(repayment);
        }

        const utr = normalizeUtr(repayment.utr_number);
        if (utr.length >= 5) {
            if (!byUtr.has(utr)) byUtr.set(utr, []);
            byUtr.get(utr).push(repayment);
        }

        const key = amountKey(repayment.amount);
        if (!byAmount.has(key)) byAmount.set(key, []);
        byAmount.get(key).push(repayment);
    }

    return { byId, byAppNumber, byUtr, byAmount };
};

const toPreviewMatch = (match) => ({
    repaymentId: match.repaymentId,
    applicationNumber: match.applicationNumber,
    customerName: match.customerName,
    amount: match.amount,
    expectedAmount: match.expectedAmount,
    emiNumber: match.emiNumber,
    utrNumber: match.utrNumber,
    matchType: match.matchType,
    status: match.status,
    confidence: HIGH_CONFIDENCE_MATCH_TYPES.has(match.matchType) ? 'high' : 'review',
    autoSelectable:
        HIGH_CONFIDENCE_MATCH_TYPES.has(match.matchType) &&
        ['ready', 'ready_settlement'].includes(match.status),
    settlementId: match.settlementId || null,
    narrationPreview: match.narrationPreview || '',
});

const loadApprovedSettlements = async (openRepayments = []) => {
    const loanIds = [...new Set(openRepayments.map((r) => r.loan_application_id).filter(Boolean))];
    if (!loanIds.length) return new Map();

    const placeholders = loanIds.map(() => '?').join(',');
    const settlements = await db.queryAll(
        `SELECT * FROM tbl_settlement_requests WHERE loan_application_id IN (${placeholders}) AND status = 'approved'`,
        loanIds
    );

    const byLoanId = new Map();
    for (const settlement of settlements) {
        byLoanId.set(settlement.loan_application_id, settlement);
    }
    return byLoanId;
};

const analyzeRows = async (rows, headers) => {
    const descCol = findColumn(headers, ['description', 'narration', 'particulars', 'remarks', 'transaction details']);
    const typeCol = findColumn(headers, ['type', 'cr/dr', 'transaction type', 'dr/cr']);
    const creditCol = findColumn(headers, ['credit', 'deposit', 'cr amount', 'deposit amt', 'credit amount']);
    const debitCol = findColumn(headers, ['debit', 'withdrawal', 'dr amount', 'withdrawal amt', 'debit amount']);
    const amountCol = findColumn(headers, ['amount', 'transaction amount', 'txn amount', 'value']);
    const utrCol = findColumn(headers, ['utr', 'ref', 'reference', 'txn id']);

    if (!descCol || (!amountCol && !creditCol)) {
        const error = new Error(
            'Could not identify Description/Narration and Amount/Credit columns. Please use a standard bank export (XLSX or CSV).'
        );
        error.code = 'INVALID_COLUMNS';
        error.headers = headers;
        throw error;
    }

    const matches = [];
    const amountMismatch = [];
    const unmatched = [];

    const openRepayments = await db.queryAll(`
        SELECT r.id, r.loan_application_id, r.user_id, r.amount, r.emi_number,
               r.utr_number, r.status,
               la.lead_id, la.loan_account_number, up.full_name
        FROM ${TABLES.REPAYMENTS} r
        JOIN ${TABLES.LOAN_APPLICATIONS} la ON r.loan_application_id = la.id
        LEFT JOIN ${TABLES.USER_PROFILES} up ON r.user_id = up.user_id
        WHERE r.status IN ('pending', 'under_review')
    `);

    const repaymentIndex = buildRepaymentIndex(openRepayments);
    const settlementByLoanId = await loadApprovedSettlements(openRepayments);
    const refPattern = /LNREP(\d+)/i;

    for (const row of rows) {
        const description = String(row[descCol] || '');
        const amount = getCreditAmount(row, creditCol, debitCol, amountCol, typeCol);
        if (amount <= 0) continue;

        let dbRepayment = null;
        let matchType = null;
        const refMatch = description.match(refPattern);

        if (refMatch) {
            const repaymentId = parseInt(refMatch[1], 10);
            dbRepayment = repaymentIndex.byId.get(repaymentId) || null;
            if (dbRepayment) matchType = 'ID';
        }

        if (!dbRepayment) {
            const statementUtr = String(utrCol && row[utrCol] ? row[utrCol] : '').trim().toUpperCase();
            const descriptionUpper = description.toUpperCase();

            for (const [dbUtr, repayments] of repaymentIndex.byUtr.entries()) {
                if ((statementUtr && statementUtr.includes(dbUtr)) || descriptionUpper.includes(dbUtr)) {
                    dbRepayment =
                        repayments.find((r) => Math.abs(amount - parseFloat(r.amount)) < 1) || repayments[0];
                    matchType = 'UTR_SUBSTRING';
                    break;
                }
            }
        }

        if (!dbRepayment) {
            for (const [appNumber, appRepayments] of repaymentIndex.byAppNumber.entries()) {
                if (!description.toUpperCase().includes(appNumber)) continue;
                dbRepayment =
                    appRepayments.find((r) => Math.abs(amount - parseFloat(r.amount)) < 1) || appRepayments[0];
                matchType = 'APP_NUM';
                break;
            }
        }

        if (!dbRepayment) {
            const amountBucket = repaymentIndex.byAmount.get(amountKey(amount)) || [];
            const nameMatch = amountBucket.find((r) => {
                const fullName = String(r.full_name || '').trim().toUpperCase();
                if (!fullName) return false;
                const parts = fullName.split(' ').filter((p) => p.length > 2);
                return parts.some((p) => description.toUpperCase().includes(p));
            });
            if (nameMatch) {
                dbRepayment = nameMatch;
                matchType = 'NAME_AMOUNT';
            }
        }

        if (!dbRepayment && amount > 0) {
            const exactMatches = repaymentIndex.byAmount.get(amountKey(amount)) || [];
            if (exactMatches.length === 1) {
                dbRepayment = exactMatches[0];
                matchType = 'UNIQUE_AMOUNT';
            }
        }

        if (dbRepayment) {
            const expectedAmount = parseFloat(dbRepayment.amount);
            const utrMatchArr =
                description.match(/\b(\d{12})\b/) ||
                description.match(/(?:UPI|NEFT|IMPS|RTGS)\/[A-Z]+\/([A-Z0-9]{8,22})/i);
            const extractedUtr =
                (utrMatchArr ? utrMatchArr[1] : utrCol ? row[utrCol] : null) || dbRepayment.utr_number;
            const narrationPreview = description.slice(0, 120);

            if (Math.abs(amount - expectedAmount) < 1) {
                matches.push({
                    repaymentId: dbRepayment.id,
                    applicationNumber: dbRepayment.lead_id || publicLoanRef(dbRepayment),
                    customerName: dbRepayment.full_name,
                    amount,
                    expectedAmount,
                    emiNumber: dbRepayment.emi_number,
                    utrNumber: extractedUtr,
                    matchType,
                    status: 'ready',
                    narrationPreview,
                });
            } else {
                const settlement = settlementByLoanId.get(dbRepayment.loan_application_id);

                if (settlement && Math.abs(amount - parseFloat(settlement.proposed_settlement_amount)) < 1) {
                    matches.push({
                        repaymentId: dbRepayment.id,
                        settlementId: settlement.id,
                        applicationNumber: dbRepayment.lead_id || publicLoanRef(dbRepayment),
                        customerName: dbRepayment.full_name,
                        amount,
                        expectedAmount: parseFloat(settlement.proposed_settlement_amount),
                        emiNumber: 'Settlement',
                        utrNumber: extractedUtr,
                        matchType,
                        status: 'ready_settlement',
                        narrationPreview,
                    });
                } else {
                    amountMismatch.push({
                        repaymentId: dbRepayment.id,
                        applicationNumber: dbRepayment.lead_id || publicLoanRef(dbRepayment),
                        customerName: dbRepayment.full_name,
                        amount,
                        expectedAmount,
                        emiNumber: dbRepayment.emi_number,
                        utrNumber: extractedUtr,
                        matchType,
                        status: 'amount_mismatch',
                        narrationPreview,
                    });
                }
            }
        } else if (amount > 0) {
            unmatched.push({
                reason: refMatch
                    ? 'Reference ID found but not pending in system'
                    : 'No valid reference (LNREP or UTR) found',
                reference: refMatch ? refMatch[0] : 'None',
                narrationPreview: description.slice(0, 120),
                amount,
            });
        }
    }

    const previewMatches = matches.map(toPreviewMatch);
    const previewMismatch = amountMismatch.map(toPreviewMatch);

    return {
        summary: {
            totalRows: rows.length,
            processed: previewMatches.length + previewMismatch.length,
            ready: previewMatches.length,
            mismatch: previewMismatch.length,
            unmatchedCount: unmatched.length,
            autoSelectable: previewMatches.filter((m) => m.autoSelectable).length,
            highConfidenceOnly: true,
        },
        matches: previewMatches,
        amountMismatch: previewMismatch,
        unmatched: unmatched.slice(0, 100),
    };
};

const mapItemRowToDb = (batchId, itemType, payload) => {
    if (itemType === 'unmatched') {
        return {
            batch_id: batchId,
            item_type: 'unmatched',
            unmatched_reason: payload.reason,
            unmatched_reference: payload.reference,
            narration_preview: payload.narrationPreview,
            amount: payload.amount || null,
            commit_status: 'skipped',
        };
    }

    const preview = toPreviewMatch({ ...payload, status: payload.status });
    return {
        batch_id: batchId,
        item_type: itemType === 'match' ? 'match' : 'mismatch',
        repayment_id: preview.repaymentId,
        settlement_id: preview.settlementId,
        application_number: preview.applicationNumber,
        customer_name: preview.customerName,
        amount: preview.amount,
        expected_amount: preview.expectedAmount,
        emi_number: String(preview.emiNumber),
        utr_number: preview.utrNumber,
        match_type: preview.matchType,
        item_status: preview.status,
        confidence: preview.confidence,
        auto_selectable: preview.autoSelectable ? 1 : 0,
        narration_preview: preview.narrationPreview,
    };
};

const persistBatchItems = async (batchId, analysis) => {
    const rows = [
        ...analysis.matches.map((m) => mapItemRowToDb(batchId, 'match', m)),
        ...analysis.amountMismatch.map((m) => mapItemRowToDb(batchId, 'mismatch', m)),
        ...analysis.unmatched.map((u) => mapItemRowToDb(batchId, 'unmatched', u)),
    ];

    if (!rows.length) return;

    const columns = [
        'batch_id',
        'item_type',
        'repayment_id',
        'settlement_id',
        'application_number',
        'customer_name',
        'amount',
        'expected_amount',
        'emi_number',
        'utr_number',
        'match_type',
        'item_status',
        'confidence',
        'auto_selectable',
        'narration_preview',
        'unmatched_reason',
        'unmatched_reference',
        'commit_status',
    ];

    for (let i = 0; i < rows.length; i += ITEM_INSERT_CHUNK) {
        const chunk = rows.slice(i, i + ITEM_INSERT_CHUNK);
        const placeholders = chunk.map(() => `(${columns.map(() => '?').join(',')})`).join(',');
        const params = chunk.flatMap((row) => [
            row.batch_id,
            row.item_type,
            row.repayment_id ?? null,
            row.settlement_id ?? null,
            row.application_number ?? null,
            row.customer_name ?? null,
            row.amount ?? null,
            row.expected_amount ?? null,
            row.emi_number ?? null,
            row.utr_number ?? null,
            row.match_type ?? null,
            row.item_status ?? null,
            row.confidence ?? null,
            row.auto_selectable ?? 0,
            row.narration_preview ?? null,
            row.unmatched_reason ?? null,
            row.unmatched_reference ?? null,
            row.commit_status ?? 'pending',
        ]);
        await db.insertAll(
            `INSERT INTO ${TABLES.RECONCILIATION_ITEMS} (${columns.join(',')}) VALUES ${placeholders}`,
            params
        );
    }
};

const buildResultPayload = (batchId, analysis, { asyncJob = false, status = 'completed' } = {}) => ({
    batchId,
    status,
    async: asyncJob,
    summary: analysis.summary,
    matches: analysis.matches,
    amountMismatch: analysis.amountMismatch,
    unmatched: analysis.unmatched,
});

const processBatchById = async (batchId) => {
    const batch = await db.select(TABLES.RECONCILIATION_BATCHES, '*', 'id = ?', [batchId]);
    if (!batch) throw new Error('Reconciliation batch not found');

    await db.update(
        TABLES.RECONCILIATION_BATCHES,
        { status: 'processing' },
        'id = ?',
        [batchId]
    );

    try {
        const buffer = fs.readFileSync(batch.storage_path);
        const { rows, sheetName } = parseStatementBuffer(buffer, batch.file_name);

        if (!rows.length) {
            throw new Error('The uploaded sheet is empty.');
        }

        const headers = Object.keys(rows[0]);
        const analysis = await analyzeRows(rows, headers);

        await persistBatchItems(batchId, analysis);

        await db.update(
            TABLES.RECONCILIATION_BATCHES,
            {
                status: 'completed',
                sheet_name: sheetName,
                total_rows: rows.length,
                summary_json: JSON.stringify(analysis.summary),
                completed_at: new Date(),
                error_message: null,
            },
            'id = ?',
            [batchId]
        );

        return buildResultPayload(batchId, analysis);
    } catch (error) {
        await db.update(
            TABLES.RECONCILIATION_BATCHES,
            {
                status: 'failed',
                error_message: error.message,
                completed_at: new Date(),
            },
            'id = ?',
            [batchId]
        );
        throw error;
    }
};

const queueBatchProcessing = (batchId) => {
    setImmediate(() => {
        processBatchById(batchId).catch((error) => {
            console.error(`[Reconciliation] Async batch ${batchId} failed:`, error.message);
        });
    });
};

const createAndProcessUpload = async (file, adminId) => {
    ensureUploadDir();

    const fileHash = hashBuffer(file.buffer);
    const { rows, sheetName } = parseStatementBuffer(file.buffer, file.originalname);

    if (!rows.length) {
        const error = new Error(
            'The uploaded sheet is empty. Ensure the file has transaction rows with headers like Date, Narration, and Amount/Credit.'
        );
        error.code = 'EMPTY_SHEET';
        throw error;
    }

    if (rows.length > MAX_RECONCILE_ROWS) {
        const error = new Error(
            `File has ${rows.length.toLocaleString('en-IN')} rows. Maximum allowed is ${MAX_RECONCILE_ROWS.toLocaleString('en-IN')}.`
        );
        error.code = 'TOO_MANY_ROWS';
        throw error;
    }

    const storageName = `${Date.now()}_${fileHash.slice(0, 16)}_${path.basename(file.originalname || 'statement.csv')}`;
    const storagePath = path.join(UPLOAD_DIR, storageName);
    fs.writeFileSync(storagePath, file.buffer);

    const processingMode = rows.length > ASYNC_ROW_THRESHOLD ? 'async' : 'sync';
    const batchInsert = await db.insert(TABLES.RECONCILIATION_BATCHES, {
        admin_id: adminId,
        file_name: file.originalname,
        file_hash: fileHash,
        sheet_name: sheetName,
        storage_path: storagePath,
        status: processingMode === 'async' ? 'pending' : 'processing',
        processing_mode: processingMode,
        total_rows: rows.length,
    });

    const batchId = batchInsert.insertId;

    if (processingMode === 'async') {
        queueBatchProcessing(batchId);
        return {
            batchId,
            status: 'processing',
            async: true,
            summary: {
                totalRows: rows.length,
                processed: 0,
                ready: 0,
                mismatch: 0,
                unmatchedCount: 0,
                autoSelectable: 0,
                highConfidenceOnly: true,
            },
            matches: [],
            amountMismatch: [],
            unmatched: [],
        };
    }

    const result = await processBatchById(batchId);
    return { ...result, async: false };
};

const mapDbItemToPreview = (row) => {
    if (row.item_type === 'unmatched') {
        return {
            reason: row.unmatched_reason,
            reference: row.unmatched_reference,
            narrationPreview: row.narration_preview,
            amount: row.amount ? parseFloat(row.amount) : null,
        };
    }

    return {
        id: row.id,
        repaymentId: row.repayment_id,
        applicationNumber: row.application_number,
        customerName: row.customer_name,
        amount: parseFloat(row.amount),
        expectedAmount: parseFloat(row.expected_amount),
        emiNumber: row.emi_number,
        utrNumber: row.utr_number,
        matchType: row.match_type,
        status: row.item_status,
        confidence: row.confidence,
        autoSelectable: !!row.auto_selectable,
        settlementId: row.settlement_id,
        narrationPreview: row.narration_preview,
        commitStatus: row.commit_status,
    };
};

const getBatchStatus = async (batchId, adminId, options = {}) => {
    const batch = await db.select(TABLES.RECONCILIATION_BATCHES, '*', 'id = ?', [batchId]);
    if (!batch) {
        const error = new Error('Reconciliation batch not found');
        error.code = 'NOT_FOUND';
        throw error;
    }

    const page = Math.max(1, parseInt(options.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(options.limit, 10) || 50));
    const offset = (page - 1) * limit;

    const summary = batch.summary_json
        ? typeof batch.summary_json === 'string'
            ? JSON.parse(batch.summary_json)
            : batch.summary_json
        : null;

    let matches = [];
    let amountMismatch = [];
    let unmatched = [];
    let matchTotal = 0;
    let mismatchTotal = 0;
    let unmatchedTotal = 0;

    if (batch.status === 'completed' || batch.status === 'committed') {
        const [matchRows, mismatchRows, unmatchedRows, matchCountRow, mismatchCountRow, unmatchedCountRow] =
            await Promise.all([
                db.queryAll(
                    `SELECT * FROM ${TABLES.RECONCILIATION_ITEMS} WHERE batch_id = ? AND item_type = 'match' ORDER BY id ASC LIMIT ? OFFSET ?`,
                    [batchId, limit, offset]
                ),
                db.queryAll(
                    `SELECT * FROM ${TABLES.RECONCILIATION_ITEMS} WHERE batch_id = ? AND item_type = 'mismatch' ORDER BY id ASC LIMIT ? OFFSET ?`,
                    [batchId, limit, offset]
                ),
                db.queryAll(
                    `SELECT * FROM ${TABLES.RECONCILIATION_ITEMS} WHERE batch_id = ? AND item_type = 'unmatched' ORDER BY id ASC LIMIT ? OFFSET ?`,
                    [batchId, limit, offset]
                ),
                db.query(`SELECT COUNT(*) AS total FROM ${TABLES.RECONCILIATION_ITEMS} WHERE batch_id = ? AND item_type = 'match'`, [batchId]),
                db.query(`SELECT COUNT(*) AS total FROM ${TABLES.RECONCILIATION_ITEMS} WHERE batch_id = ? AND item_type = 'mismatch'`, [batchId]),
                db.query(`SELECT COUNT(*) AS total FROM ${TABLES.RECONCILIATION_ITEMS} WHERE batch_id = ? AND item_type = 'unmatched'`, [batchId]),
            ]);

        matches = matchRows.map(mapDbItemToPreview);
        amountMismatch = mismatchRows.map(mapDbItemToPreview);
        unmatched = unmatchedRows.map(mapDbItemToPreview);
        matchTotal = matchCountRow?.total || 0;
        mismatchTotal = mismatchCountRow?.total || 0;
        unmatchedTotal = unmatchedCountRow?.total || 0;
    }

    return {
        batchId: batch.id,
        status: batch.status,
        async: batch.processing_mode === 'async',
        fileName: batch.file_name,
        sheetName: batch.sheet_name,
        totalRows: batch.total_rows,
        summary,
        matches,
        amountMismatch,
        unmatched,
        pagination: {
            page,
            limit,
            matchTotal,
            mismatchTotal,
            unmatchedTotal,
        },
        errorMessage: batch.error_message,
        committedCount: batch.committed_count,
        failedCommitCount: batch.failed_commit_count,
        createdAt: batch.created_at,
        completedAt: batch.completed_at,
        committedAt: batch.committed_at,
    };
};

const listBatches = async (adminId, limit = 20) => {
    const rows = await db.queryAll(
        `SELECT id, file_name, status, processing_mode, total_rows, summary_json,
                committed_count, failed_commit_count, created_at, completed_at, committed_at
         FROM ${TABLES.RECONCILIATION_BATCHES}
         WHERE admin_id = ?
         ORDER BY id DESC
         LIMIT ?`,
        [adminId, limit]
    );

    return rows.map((row) => ({
        batchId: row.id,
        fileName: row.file_name,
        status: row.status,
        processingMode: row.processing_mode,
        totalRows: row.total_rows,
        summary: row.summary_json
            ? typeof row.summary_json === 'string'
                ? JSON.parse(row.summary_json)
                : row.summary_json
            : null,
        committedCount: row.committed_count,
        failedCommitCount: row.failed_commit_count,
        createdAt: row.created_at,
        completedAt: row.completed_at,
        committedAt: row.committed_at,
    }));
};

const commitReconciliationMatches = async (adminId, matchIds, batchId = null) => {
    const results = { success: 0, failed: 0, errors: [] };
    const seenRepaymentIds = new Set();
    const seenUtrs = new Set();

    for (const item of matchIds) {
        const repaymentId = parseInt(item.repaymentId, 10);
        if (!repaymentId) {
            results.failed++;
            results.errors.push({ id: item.repaymentId, error: 'Invalid repayment ID' });
            continue;
        }

        if (seenRepaymentIds.has(repaymentId)) {
            results.failed++;
            results.errors.push({ id: repaymentId, error: 'Duplicate repayment in batch' });
            continue;
        }
        seenRepaymentIds.add(repaymentId);

        if (item.status === 'amount_mismatch') {
            results.failed++;
            results.errors.push({ id: repaymentId, error: 'Amount mismatch rows must be verified manually' });
            await markItemCommit(batchId, repaymentId, 'failed', 'Amount mismatch rows must be verified manually');
            continue;
        }

        if (!['ready', 'ready_settlement'].includes(item.status)) {
            results.failed++;
            results.errors.push({ id: repaymentId, error: 'Only ready matches can be committed' });
            await markItemCommit(batchId, repaymentId, 'failed', 'Only ready matches can be committed');
            continue;
        }

        const normalizedUtr = normalizeUtr(item.utrNumber);
        if (normalizedUtr) {
            if (seenUtrs.has(normalizedUtr)) {
                results.failed++;
                results.errors.push({ id: repaymentId, error: `Duplicate UTR in batch: ${normalizedUtr}` });
                await markItemCommit(batchId, repaymentId, 'failed', `Duplicate UTR in batch: ${normalizedUtr}`);
                continue;
            }
            seenUtrs.add(normalizedUtr);

            try {
                await assertUtrNotUsed(normalizedUtr, repaymentId);
            } catch (utrError) {
                results.failed++;
                results.errors.push({ id: repaymentId, error: utrError.message });
                await markItemCommit(batchId, repaymentId, 'failed', utrError.message);
                continue;
            }
        }

        try {
            if (item.settlementId) {
                await collectionService.recordSettlementPayment(item.settlementId, {
                    amountPaid: item.amount,
                    paymentMode: 'reconciliation',
                    adminId,
                });
            } else {
                await verifyRepaymentPaid(repaymentId, adminId, {
                    utrNumber: item.utrNumber,
                    paymentMode: 'reconciliation',
                });
            }
            results.success++;
            await markItemCommit(batchId, repaymentId, 'success', null);
        } catch (err) {
            results.failed++;
            results.errors.push({ id: repaymentId, error: err.message });
            await markItemCommit(batchId, repaymentId, 'failed', err.message);
        }
    }

    if (batchId) {
        await db.update(
            TABLES.RECONCILIATION_BATCHES,
            {
                status: 'committed',
                committed_count: results.success,
                failed_commit_count: results.failed,
                committed_at: new Date(),
            },
            'id = ?',
            [batchId]
        );
    }

    return results;
};

const markItemCommit = async (batchId, repaymentId, commitStatus, commitError) => {
    if (!batchId || !repaymentId) return;

    await db.update(
        TABLES.RECONCILIATION_ITEMS,
        {
            commit_status: commitStatus,
            commit_error: commitError,
            committed_at: commitStatus === 'success' ? new Date() : null,
        },
        'batch_id = ? AND repayment_id = ?',
        [batchId, repaymentId]
    );
};

module.exports = {
    MAX_RECONCILE_ROWS,
    ASYNC_ROW_THRESHOLD,
    createAndProcessUpload,
    getBatchStatus,
    listBatches,
    commitReconciliationMatches,
    processBatchById,
};
