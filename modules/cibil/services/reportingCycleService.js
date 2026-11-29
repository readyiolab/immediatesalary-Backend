const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const moment = require('moment');
const db = require('../../../config/database');
const extractor = require('./extractorService');
const { mapLosRowToCanonical, flattenCanonicalForGrid } = require('./accountMapperService');
const { validateCanonical } = require('./validationService');
const { generateTudfFromCanonicals } = require('./tudf/tudfBuilder');
const N = require('./normalizerService');

const CYCLES = 'tbl_cibil_reporting_cycles';
const ACCOUNTS = 'tbl_cibil_cycle_accounts';
const ERRORS = 'tbl_cibil_validation_errors';
const SUBMISSIONS = 'tbl_cibil_submissions';

function hashJson(obj) {
  return crypto.createHash('sha256').update(JSON.stringify(obj)).digest('hex');
}

async function createCycle(payload, adminId) {
  const reportingDate = payload.reportingDate || moment().format('YYYY-MM-DD');
  const cycleCode = payload.cycleCode || process.env.CIBIL_CYCLE_IDENT || 'NB';
  const memberId = payload.memberId || process.env.CIBIL_MEMBER_ID || '';
  const shortName = payload.shortName || process.env.CIBIL_SHORT_NAME || '';
  const authenticationMethod =
    payload.authenticationMethod || process.env.CIBIL_AUTH_METHOD || 'A';

  const result = await db.insert(CYCLES, {
    cycle_code: cycleCode,
    reporting_date: reportingDate,
    status: 'DRAFT',
    member_id: memberId,
    short_name: shortName,
    authentication_method: authenticationMethod,
    future_use: payload.futureUse || null,
    member_data: payload.memberData || null,
    config_json: JSON.stringify({
      startDate: payload.startDate || null,
      endDate: payload.endDate || null,
      statuses: payload.statuses || extractor.DEFAULT_STATUSES,
      state: payload.state || null,
    }),
    created_by: adminId || null,
    updated_by: adminId || null,
  });

  return getCycle(result.insertId || result.id);
}

async function listCycles({ limit = 50, offset = 0 } = {}) {
  return db.queryAll(
    `SELECT * FROM ${CYCLES} ORDER BY id DESC LIMIT ? OFFSET ?`,
    [limit, offset]
  );
}

async function getCycle(id) {
  return db.query(`SELECT * FROM ${CYCLES} WHERE id = ?`, [id]);
}

function parseConfig(cycle) {
  let cfg = {};
  try {
    cfg = typeof cycle.config_json === 'string'
      ? JSON.parse(cycle.config_json || '{}')
      : cycle.config_json || {};
  } catch (_) {
    cfg = {};
  }
  return cfg;
}

async function loadAccountsIntoCycle(cycleId, adminId) {
  const cycle = await getCycle(cycleId);
  if (!cycle) throw new Error('Reporting cycle not found');

  await db.query(
    `UPDATE ${CYCLES} SET status = 'VALIDATING', updated_by = ?, updated_at = NOW() WHERE id = ?`,
    [adminId || null, cycleId]
  );

  // Reset prior accounts/errors for idempotent reload
  await db.query(`DELETE FROM ${ERRORS} WHERE reporting_cycle_id = ?`, [cycleId]);
  await db.query(`DELETE FROM ${ACCOUNTS} WHERE reporting_cycle_id = ?`, [cycleId]);

  const cfg = parseConfig(cycle);
  const header = {
    memberId: cycle.member_id,
    shortName: cycle.short_name,
    reportingDate: cycle.reporting_date,
  };

  let afterId = 0;
  let eligible = 0;
  let valid = 0;
  let failed = 0;
  const batchSize = extractor.DEFAULT_BATCH;

  // eslint-disable-next-line no-constant-condition
  while (true) {
    const rows = await extractor.extractEligibleLoans({
      startDate: cfg.startDate,
      endDate: cfg.endDate,
      statuses: cfg.statuses,
      state: cfg.state,
      afterId,
      limit: batchSize,
    });
    if (!rows.length) break;

    const loanIds = rows.map((r) => r.loan_application_id);
    const [repayMap, settleMap] = await Promise.all([
      extractor.loadRepaymentAggregates(loanIds),
      extractor.loadSettlementAmounts(loanIds),
    ]);

    for (const raw of rows) {
      eligible += 1;
      afterId = Math.max(afterId, Number(raw.loan_application_id));
      const canon = await mapLosRowToCanonical(
        raw,
        {
          repayment: repayMap.get(Number(raw.loan_application_id)),
          settlement: settleMap.get(Number(raw.loan_application_id)),
        },
        header
      );
      const result = validateCanonical(canon);
      canon.meta.validation_status = result.valid ? 'valid' : 'invalid';
      if (result.valid) valid += 1;
      else failed += 1;

      await db.insert(ACCOUNTS, {
        reporting_cycle_id: cycleId,
        loan_application_id: raw.loan_application_id,
        user_id: raw.user_id,
        account_number: canon.account.account_number,
        eligibility_status: 'eligible',
        validation_status: result.valid ? 'valid' : 'invalid',
        canonical_json: JSON.stringify(canon),
        canonical_hash: hashJson(canon),
      });

      for (const e of result.errors) {
        await db.insert(ERRORS, {
          reporting_cycle_id: cycleId,
          loan_application_id: e.loan_application_id,
          customer_id: e.customer_id,
          account_number: e.account_number,
          segment: e.segment,
          field: e.field,
          error_code: e.error_code,
          error_message: e.error_message,
          severity: e.severity,
          recommended_action: e.recommended_action,
        });
      }
    }

    if (rows.length < batchSize) break;
  }

  const status = failed > 0 ? 'VALIDATION_FAILED' : eligible > 0 ? 'READY' : 'DRAFT';
  await db.query(
    `UPDATE ${CYCLES}
     SET status = ?, eligible_count = ?, validated_count = ?, failed_count = ?, generated_count = 0,
         updated_by = ?, updated_at = NOW()
     WHERE id = ?`,
    [status, eligible, valid, failed, adminId || null, cycleId]
  );

  return getCycle(cycleId);
}

async function getCycleGrid(cycleId, { page = 1, pageSize = 50, onlyInvalid = false, maskSensitive = true } = {}) {
  const cycle = await getCycle(cycleId);
  if (!cycle) throw new Error('Reporting cycle not found');

  const where = ['reporting_cycle_id = ?'];
  const params = [cycleId];
  if (onlyInvalid) {
    where.push(`validation_status = 'invalid'`);
  }

  const countRow = await db.query(
    `SELECT COUNT(*) AS cnt FROM ${ACCOUNTS} WHERE ${where.join(' AND ')}`,
    params
  );
  const total = parseInt(countRow?.cnt || 0, 10);
  const offset = (Math.max(1, page) - 1) * pageSize;

  const rows = await db.queryAll(
    `SELECT * FROM ${ACCOUNTS}
     WHERE ${where.join(' AND ')}
     ORDER BY id ASC
     LIMIT ? OFFSET ?`,
    [...params, pageSize, offset]
  );

  const records = (rows || []).map((row) => {
    let canon = {};
    try {
      canon = typeof row.canonical_json === 'string'
        ? JSON.parse(row.canonical_json)
        : row.canonical_json || {};
    } catch (_) {
      canon = {};
    }
    return flattenCanonicalForGrid(canon, { maskSensitive });
  });

  return {
    cycle,
    pagination: { page: Number(page), pageSize: Number(pageSize), total },
    reconciliation: {
      eligible: cycle.eligible_count,
      validated: cycle.validated_count,
      failed: cycle.failed_count,
      generated: cycle.generated_count,
    },
    records,
  };
}

async function getValidationErrors(cycleId, { limit = 200, offset = 0 } = {}) {
  return db.queryAll(
    `SELECT * FROM ${ERRORS}
     WHERE reporting_cycle_id = ?
     ORDER BY id ASC
     LIMIT ? OFFSET ?`,
    [cycleId, limit, offset]
  );
}

async function generateForCycle(cycleId, adminId) {
  const cycle = await getCycle(cycleId);
  if (!cycle) throw new Error('Reporting cycle not found');
  if (['VALIDATION_FAILED', 'DRAFT'].includes(cycle.status) && Number(cycle.validated_count) === 0) {
    throw new Error('Cannot generate: no validated accounts. Load and validate the cycle first.');
  }
  if (Number(cycle.failed_count) > 0 && process.env.CIBIL_ALLOW_PARTIAL_GENERATE !== 'true') {
    // Allow generate of valid-only subset, but block full submit later
  }

  await db.query(
    `UPDATE ${CYCLES} SET status = 'GENERATING', updated_by = ?, updated_at = NOW() WHERE id = ?`,
    [adminId || null, cycleId]
  );

  const rows = await db.queryAll(
    `SELECT canonical_json FROM ${ACCOUNTS}
     WHERE reporting_cycle_id = ? AND validation_status = 'valid'
     ORDER BY id ASC`,
    [cycleId]
  );

  const canonicals = (rows || []).map((r) => {
    try {
      return typeof r.canonical_json === 'string' ? JSON.parse(r.canonical_json) : r.canonical_json;
    } catch (_) {
      return null;
    }
  }).filter(Boolean);

  const reportingDateDdmmyyyy = N.formatDateDdmmyyyy(cycle.reporting_date);
  const artifact = generateTudfFromCanonicals(canonicals, {
    memberId: cycle.member_id,
    shortName: cycle.short_name,
    cycleCode: cycle.cycle_code,
    authenticationMethod: cycle.authentication_method,
    futureUse: cycle.future_use,
    memberData: cycle.member_data,
    reportingDateDdmmyyyy,
  });

  const exportDir = path.join(process.cwd(), 'public', 'exports', 'cibil');
  fs.mkdirSync(exportDir, { recursive: true });
  const filePath = path.join(exportDir, artifact.fileName);
  fs.writeFileSync(filePath, artifact.content, 'utf8');

  const sub = await db.insert(SUBMISSIONS, {
    reporting_cycle_id: cycleId,
    file_name: artifact.fileName,
    file_path: filePath,
    file_content: artifact.content,
    record_count: artifact.recordCount,
    account_count: artifact.recordCount,
    file_size: artifact.fileSize,
    file_hash: artifact.fileHash,
    status: 'GENERATED',
    generated_at: new Date(),
    generated_by: adminId || null,
  });

  await db.query(
    `UPDATE ${CYCLES}
     SET status = 'GENERATED', generated_count = ?, updated_by = ?, updated_at = NOW()
     WHERE id = ?`,
    [artifact.recordCount, adminId || null, cycleId]
  );

  return {
    cycle: await getCycle(cycleId),
    submissionId: sub.insertId || sub.id,
    ...artifact,
    filePath,
    reconciliation: {
      eligible: cycle.eligible_count,
      validated: cycle.validated_count,
      failed: cycle.failed_count,
      generated: artifact.recordCount,
      unexplainedGap: Math.max(0, Number(cycle.validated_count) - artifact.recordCount),
    },
  };
}

async function getLatestSubmission(cycleId) {
  return db.query(
    `SELECT id, reporting_cycle_id, file_name, file_path, file_content, record_count, account_count,
            file_size, file_hash, status, generated_at, generated_by, submitted_at, submitted_by,
            reference_number, success_count, error_count, response_ref, created_at
     FROM ${SUBMISSIONS}
     WHERE reporting_cycle_id = ?
     ORDER BY id DESC LIMIT 1`,
    [cycleId]
  );
}

/**
 * Download TUDF for a cycle. If no file exists yet, generate one first (ops-friendly).
 */
async function downloadSubmission(cycleId, adminId = null, { autoGenerate = true } = {}) {
  let sub = await getLatestSubmission(cycleId);
  if (!sub && autoGenerate) {
    await generateForCycle(cycleId, adminId);
    sub = await getLatestSubmission(cycleId);
  }
  if (!sub) {
    throw new Error(
      'No generated file for this cycle. Click "Generate TUDF" first, then Download.'
    );
  }
  let content = sub.file_content;
  if (!content && sub.file_path && fs.existsSync(sub.file_path)) {
    content = fs.readFileSync(sub.file_path, 'utf8');
  }
  if (!content) {
    throw new Error(
      'Generated file content missing on server. Click "Generate TUDF" again, then Download.'
    );
  }
  const hash = crypto.createHash('sha256').update(content, 'utf8').digest('hex');
  if (hash !== sub.file_hash) {
    throw new Error('File integrity check failed — regenerate the TUDF file');
  }
  return { ...sub, content };
}

async function markSubmitted(cycleId, adminId, { referenceNumber } = {}) {
  const cycle = await getCycle(cycleId);
  if (!cycle) throw new Error('Reporting cycle not found');
  if (Number(cycle.failed_count) > 0) {
    throw new Error('Cannot submit while validation failures remain');
  }
  if (cycle.status !== 'GENERATED' && cycle.status !== 'READY') {
    throw new Error(`Cannot submit cycle in status ${cycle.status}`);
  }
  if (process.env.CIBIL_SPEC_LOADED !== 'true') {
    throw new Error('Official CIBIL TUDF specification not loaded (CIBIL_SPEC_LOADED≠true). Generation/download allowed; production submit blocked.');
  }

  const sub = await getLatestSubmission(cycleId);
  if (!sub) throw new Error('Generate the TUDF file before submit');

  await db.query(
    `UPDATE ${SUBMISSIONS}
     SET status = 'SUBMITTED', submitted_at = NOW(), submitted_by = ?, reference_number = ?
     WHERE id = ?`,
    [adminId || null, referenceNumber || null, sub.id]
  );
  await db.query(
    `UPDATE ${CYCLES} SET status = 'SUBMITTED', updated_by = ?, updated_at = NOW() WHERE id = ?`,
    [adminId || null, cycleId]
  );
  return getCycle(cycleId);
}

module.exports = {
  createCycle,
  listCycles,
  getCycle,
  loadAccountsIntoCycle,
  getCycleGrid,
  getValidationErrors,
  generateForCycle,
  getLatestSubmission,
  downloadSubmission,
  markSubmitted,
};
