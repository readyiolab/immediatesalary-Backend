const db = require('../../../config/database');
const TABLES = require('../../../config/tables');
const config = require('../../../config/dotenvConfig');

function parseJsonField(value) {
  if (!value) return null;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

const CIBIL_SELECT = `
  id, user_id, loan_application_id, cibil_score, score_date, total_accounts, active_accounts,
  total_outstanding, total_overdue_amount, overdue_accounts_count, days_past_due,
  hard_inquiries_6months, on_time_payments_percent, late_payments_count,
  defaults_count, settlements_count, verification_status, report_date, created_at,
  inquiries_last_30_days, overdue_accounts, provider, provider_result_code,
  raw_report_json, pdf_storage_key, client_ref_num
`;

function emptyCibilResult(summary = 'No CIBIL report on file') {
  return {
    available: false,
    score: null,
    report_summary: summary,
    delinquencies: null,
    existing_loans: null,
    enquiries_last_6m: null,
  };
}

function mapCibilRow(row) {
  if (!row) return emptyCibilResult();
  return {
    available: true,
    score: row.cibil_score,
    report_summary: `CIBIL ${row.cibil_score ?? 'N/A'} | overdue ₹${row.total_overdue_amount ?? 0} | DPD ${row.days_past_due ?? 0}`,
    delinquencies: row.late_payments_count ?? 0,
    existing_loans: row.active_accounts ?? 0,
    enquiries_last_6m: row.hard_inquiries_6months ?? 0,
    total_overdue_amount: row.total_overdue_amount != null ? Number(row.total_overdue_amount) : null,
    defaults_count: row.defaults_count ?? 0,
    verification_status: row.verification_status,
    raw: row,
  };
}

function isHit101(row) {
  return row && Number(row.provider_result_code) === 101;
}

function isFreshEnough(row, maxAgeDays) {
  if (!row?.created_at) return false;
  const ageMs = Date.now() - new Date(row.created_at).getTime();
  return Number.isFinite(ageMs) && ageMs >= 0 && ageMs < maxAgeDays * 24 * 60 * 60 * 1000;
}

/**
 * Latest CIBIL row for user (any result code). Includes loan_application_id.
 */
async function loadLatestCibilReport(userId) {
  const row = await db.query(
    `SELECT ${CIBIL_SELECT}
     FROM ${TABLES.CIBIL_REPORTS}
     WHERE user_id = ?
     ORDER BY id DESC
     LIMIT 1`,
    [userId]
  );
  return mapCibilRow(row);
}

/**
 * Best usable CRIF for credit decision:
 * 1. provider_result_code=101 for this application
 * 2. any fresh 101 for the user (within maxAgeDays)
 * 3. latest row for the user (may be incomplete — caller decides)
 *
 * @returns {Promise<object & { reuseKind?: 'app_scoped'|'fresh_user'|'latest'|null }>}
 */
async function loadBestCibilReport({ userId, applicationId = null, maxAgeDays = null, appScopedOnly = false } = {}) {
  if (!userId) return { ...emptyCibilResult(), reuseKind: null };

  const ageDays = maxAgeDays != null ? maxAgeDays : config.digitapCibilMaxAgeDays || 30;

  if (applicationId) {
    const appRow = await db.query(
      `SELECT ${CIBIL_SELECT}
       FROM ${TABLES.CIBIL_REPORTS}
       WHERE user_id = ?
         AND loan_application_id = ?
         AND provider_result_code = 101
       ORDER BY id DESC
       LIMIT 1`,
      [userId, applicationId]
    );
    if (appRow) {
      return { ...mapCibilRow(appRow), reuseKind: 'app_scoped' };
    }
  }

  // Reloan: only this application's own pull counts (e.g. a fresh 102 no-record)
  if (appScopedOnly) {
    if (!applicationId) return { ...emptyCibilResult(), reuseKind: null };
    const latestForApp = await db.query(
      `SELECT ${CIBIL_SELECT}
       FROM ${TABLES.CIBIL_REPORTS}
       WHERE user_id = ?
         AND loan_application_id = ?
       ORDER BY id DESC
       LIMIT 1`,
      [userId, applicationId]
    );
    const mapped = mapCibilRow(latestForApp);
    return { ...mapped, reuseKind: mapped.available ? 'latest' : null };
  }

  const fresh101 = await db.query(
    `SELECT ${CIBIL_SELECT}
     FROM ${TABLES.CIBIL_REPORTS}
     WHERE user_id = ?
       AND provider_result_code = 101
     ORDER BY id DESC
     LIMIT 1`,
    [userId]
  );
  if (fresh101 && isFreshEnough(fresh101, ageDays)) {
    return { ...mapCibilRow(fresh101), reuseKind: 'fresh_user' };
  }

  // Prefer any 101 (even older) over a newer incomplete/failed row
  if (fresh101 && isHit101(fresh101)) {
    return { ...mapCibilRow(fresh101), reuseKind: 'fresh_user' };
  }

  const latest = await loadLatestCibilReport(userId);
  return { ...latest, reuseKind: latest.available ? 'latest' : null };
}

/**
 * Usable stored hit (101) for fallback after a failed live pull.
 */
async function loadStoredHit101({ userId, applicationId = null, appScopedOnly = false } = {}) {
  if (!userId) return emptyCibilResult();

  if (applicationId) {
    const appRow = await db.query(
      `SELECT ${CIBIL_SELECT}
       FROM ${TABLES.CIBIL_REPORTS}
       WHERE user_id = ?
         AND loan_application_id = ?
         AND provider_result_code = 101
       ORDER BY id DESC
       LIMIT 1`,
      [userId, applicationId]
    );
    if (appRow) return mapCibilRow(appRow);
  }

  if (appScopedOnly) return emptyCibilResult();

  const any101 = await db.query(
    `SELECT ${CIBIL_SELECT}
     FROM ${TABLES.CIBIL_REPORTS}
     WHERE user_id = ?
       AND provider_result_code = 101
     ORDER BY id DESC
     LIMIT 1`,
    [userId]
  );
  return mapCibilRow(any101);
}

async function loadLatestBankAnalysis(userId, applicationId) {
  const row = await db.query(
    `SELECT id, user_id, loan_application_id, analysis_status, avg_monthly_balance,
            salary_credits_count, bounce_count, analysis_report, bank_name, created_at
     FROM ${TABLES.BANK_STATEMENTS}
     WHERE user_id = ? AND (loan_application_id = ? OR loan_application_id IS NULL)
     ORDER BY (loan_application_id = ?) DESC, id DESC
     LIMIT 1`,
    [userId, applicationId, applicationId]
  );

  if (!row) {
    return {
      available: false,
      avg_monthly_balance: null,
      salary_credits: false,
      bounce_count: null,
      emi_to_income_ratio: null,
      cash_flow_stability: 'unknown',
    };
  }

  const analysisReport = parseJsonField(row.analysis_report) || {};
  const avgBalance = row.avg_monthly_balance != null
    ? Number(row.avg_monthly_balance)
    : (analysisReport.avg_monthly_balance != null ? Number(analysisReport.avg_monthly_balance) : null);

  const bounceCount = row.bounce_count != null
    ? Number(row.bounce_count)
    : (analysisReport.bounce_count != null ? Number(analysisReport.bounce_count) : 0);

  const salaryCredits = (row.salary_credits_count ?? analysisReport.salary_credits_count ?? 0) > 0;

  return {
    available: row.analysis_status === 'completed',
    analysis_status: row.analysis_status,
    avg_monthly_balance: avgBalance,
    salary_credits: salaryCredits,
    bounce_count: bounceCount,
    emi_to_income_ratio: analysisReport.emi_to_income_ratio != null
      ? Number(analysisReport.emi_to_income_ratio)
      : null,
    cash_flow_stability: analysisReport.cash_flow_stability || (bounceCount === 0 ? 'stable' : 'unstable'),
    bank_name: row.bank_name || null,
    raw: row,
    analysis_report: analysisReport,
  };
}

module.exports = {
  loadLatestCibilReport,
  loadBestCibilReport,
  loadStoredHit101,
  loadLatestBankAnalysis,
  isHit101,
  isFreshEnough,
};
