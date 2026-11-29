const fs = require('fs');
const path = require('path');
const db = require('../../../../config/database');
const { listUnassigned } = require('../allocation/allocationHelper');

const EXPORT_DIR = path.join(__dirname, '../../../../uploads/report-exports');
const PAGE_SIZE = 200;
const MAX_ROWS = 20000;

const REPORTS = {
  credit: {
    ownerColumn: 'credit_assigned_to',
    statuses: () => require('../allocation/creditAllocationService').CREDIT_OPEN_STATUSES,
  },
  telecaller: {
    ownerColumn: 'assigned_to',
    statuses: () => require('../../../loan/services/journey/reportStageMap').TELECALLER_OPEN,
  },
  underwriter: {
    ownerColumn: 'underwriter_assigned_to',
    statuses: () => require('../allocation/underwriterAllocationService').UNDERWRITER_OPEN_STATUSES,
  },
  operations: {
    ownerColumn: 'ops_assigned_to',
    statuses: () => require('../allocation/opsAllocationService').OPS_OPEN_STATUSES,
  },
};

function csvCell(value) {
  const text = value == null ? '' : String(value);
  if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function leadLine(lead) {
  return [
    lead.lead_id,
    lead.customer_name,
    lead.customer_code,
    lead.mobile,
    lead.application_status,
    lead.city,
    lead.telecaller_name,
    lead.credit_manager_name,
    lead.underwriter_name,
    lead.ops_name,
  ].map(csvCell).join(',');
}

async function createJob(adminId, reportType, filters) {
  const kind = REPORTS[reportType];
  if (!kind) {
    const err = new Error('Choose a credit, telecaller, underwriter, or operations report.');
    err.statusCode = 400;
    throw err;
  }
  const result = await db.insert('tbl_report_exports', {
    admin_id: adminId,
    report_type: reportType,
    filters_json: JSON.stringify(filters || {}),
    status: 'processing',
  });
  return result.insertId || result.insert_id;
}

function startJob(reportId) {
  setImmediate(() => {
    runJob(reportId).catch((error) => {
      console.error('[ReportExport]', error);
    });
  });
}

async function runJob(reportId) {
  const job = await db.query(
    'SELECT id, report_type, filters_json, status FROM tbl_report_exports WHERE id = ?',
    [reportId]
  );
  if (!job || job.status !== 'processing') return;

  const kind = REPORTS[job.report_type];
  const rawFilters = job.filters_json;
  let filters = rawFilters;
  if (typeof filters === 'string') {
    try { filters = JSON.parse(filters); } catch { filters = {}; }
  }
  if (typeof filters === 'string') {
    try { filters = JSON.parse(filters); } catch { filters = {}; }
  }
  if (!filters || typeof filters !== 'object') filters = {};

  fs.mkdirSync(EXPORT_DIR, { recursive: true });
  const fileName = `report-${reportId}.csv`;
  const filePath = path.join(EXPORT_DIR, fileName);
  const stream = fs.createWriteStream(filePath);
  stream.write('Case number,Customer,Customer ID,Mobile,Status,City,Telecaller,Credit manager,Underwriter,Operations\n');

  try {
    let page = 1;
    let written = 0;
    for (;;) {
      const result = await listUnassigned({
        ownerColumn: kind.ownerColumn,
        openStatuses: kind.statuses(),
        filters: { ...filters, page, pageSize: PAGE_SIZE },
        maxPageSize: PAGE_SIZE,
      });
      const leads = result.leads || [];
      for (const lead of leads) {
        if (written >= MAX_ROWS) break;
        stream.write(`${leadLine(lead)}\n`);
        written += 1;
      }
      if (written >= MAX_ROWS || leads.length < PAGE_SIZE) break;
      page += 1;
    }
    await new Promise((resolve, reject) => {
      stream.end(() => resolve());
      stream.on('error', reject);
    });
    await db.update('tbl_report_exports', {
      status: 'ready',
      file_name: fileName,
      finished_at: new Date(),
    }, 'id = ?', [reportId]);
  } catch (error) {
    stream.destroy();
    await db.update('tbl_report_exports', {
      status: 'failed',
      error_message: String(error.message || 'Export failed').slice(0, 500),
      finished_at: new Date(),
    }, 'id = ?', [reportId]);
  }
}

async function getJob(reportId, adminId) {
  const job = await db.query(
    'SELECT id, admin_id, report_type, status, error_message, created_at, finished_at FROM tbl_report_exports WHERE id = ?',
    [reportId]
  );
  if (!job || Number(job.admin_id) !== Number(adminId)) return null;
  return {
    reportId: job.id,
    status: job.status,
    error: job.error_message || null,
  };
}

function downloadPath(reportId, adminId) {
  return getJob(reportId, adminId).then(async (job) => {
    if (!job) return null;
    if (job.status !== 'ready') {
      const err = new Error(job.status === 'failed' ? (job.error || 'Export failed') : 'Report is still being prepared');
      err.statusCode = 409;
      throw err;
    }
    const row = await db.query('SELECT file_name FROM tbl_report_exports WHERE id = ?', [reportId]);
    const fileName = path.basename(String(row?.file_name || ''));
    const full = path.resolve(EXPORT_DIR, fileName);
    if (!fileName || !full.startsWith(path.resolve(EXPORT_DIR))) return null;
    if (!fs.existsSync(full)) return null;
    return { full, fileName };
  });
}

module.exports = {
  createJob,
  startJob,
  getJob,
  downloadPath,
};
