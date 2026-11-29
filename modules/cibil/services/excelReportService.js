const crypto = require('crypto');
const moment = require('moment');
const XLSX = require('xlsx');
const db = require('../../../config/database');
const { EXCEL_REPORT_HEADERS, canonicalToExcelRow } = require('../config/excelReportColumns');
const reportingCycleService = require('./reportingCycleService');

const ACCOUNTS = 'tbl_cibil_cycle_accounts';
const CYCLES = 'tbl_cibil_reporting_cycles';

function parseCanon(row) {
  try {
    return typeof row.canonical_json === 'string'
      ? JSON.parse(row.canonical_json)
      : row.canonical_json || null;
  } catch (_) {
    return null;
  }
}

/**
 * Build CIBIL Excel (.xlsx) for a reporting cycle from valid canonical rows.
 * If no accounts loaded yet and autoLoad, load from LOS first.
 */
async function buildExcelForCycle(cycleId, adminId = null, { autoLoad = true } = {}) {
  let cycle = await reportingCycleService.getCycle(cycleId);
  if (!cycle) throw new Error('Reporting cycle not found');

  let accountCount = await db.query(
    `SELECT COUNT(*) AS cnt FROM ${ACCOUNTS} WHERE reporting_cycle_id = ?`,
    [cycleId]
  );
  if (autoLoad && Number(accountCount?.cnt || 0) === 0) {
    cycle = await reportingCycleService.loadAccountsIntoCycle(cycleId, adminId);
  }

  const rowsDb = await db.queryAll(
    `SELECT canonical_json, validation_status
     FROM ${ACCOUNTS}
     WHERE reporting_cycle_id = ? AND validation_status = 'valid'
     ORDER BY id ASC`,
    [cycleId]
  );

  const cycleHeader = {
    memberId: cycle.member_id,
    shortName: cycle.short_name,
  };

  const dataRows = [];
  for (const row of rowsDb || []) {
    const canon = parseCanon(row);
    if (!canon) continue;
    dataRows.push(canonicalToExcelRow(canon, cycleHeader));
  }

  if (dataRows.length === 0) {
    throw new Error(
      'No valid accounts to export. Load from LOS and fix invalid rows, then download Excel again.'
    );
  }

  // Ensure every header key exists on each row (empty string) so columns never shift
  const normalized = dataRows.map((r) => {
    const out = {};
    for (const h of EXCEL_REPORT_HEADERS) {
      out[h] = r[h] === null || r[h] === undefined ? '' : r[h];
    }
    return out;
  });

  const worksheet = XLSX.utils.json_to_sheet(normalized, {
    header: EXCEL_REPORT_HEADERS,
    skipHeader: false,
  });
  // Force header order / width hint
  worksheet['!cols'] = EXCEL_REPORT_HEADERS.map(() => ({ wch: 18 }));

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'CIBIL_Report');

  const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
  const datePart = moment(cycle.reporting_date).isValid()
    ? moment(cycle.reporting_date).format('DDMMYYYY')
    : moment().format('DDMMYYYY');
  const fileName = `CIBIL_Report_${cycleId}_${datePart}.xlsx`;
  const fileHash = crypto.createHash('sha256').update(buffer).digest('hex');

  await db.query(
    `UPDATE ${CYCLES}
     SET generated_count = ?, updated_by = ?, updated_at = NOW()
     WHERE id = ?`,
    [normalized.length, adminId || null, cycleId]
  );

  return {
    buffer,
    fileName,
    fileHash,
    fileSize: buffer.length,
    recordCount: normalized.length,
    cycle: await reportingCycleService.getCycle(cycleId),
  };
}

module.exports = {
  buildExcelForCycle,
  EXCEL_REPORT_HEADERS,
};
