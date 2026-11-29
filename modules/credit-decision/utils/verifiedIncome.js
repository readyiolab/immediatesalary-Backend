/**
 * Derive verified monthly salary for Income-Bureau eligibility.
 * Verified when AA consent granted + completed bank analysis with estimated_monthly_income > 0.
 * Declared-only profile income is treated as unverified.
 */

const db = require('../../../config/database');
const TABLES = require('../../../config/tables');

function parseReport(raw) {
  if (!raw) return {};
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

/**
 * @param {number} userId
 * @param {number} applicationId
 * @returns {Promise<{
 *   verified_monthly_salary: number|null,
 *   salary_verification_status: 'verified'|'unverified',
 *   source: string,
 *   declared_monthly_income: number|null
 * }>}
 */
async function resolveVerifiedIncome(userId, applicationId) {
  const profile = await db.select(
    TABLES.USER_PROFILES,
    'net_monthly_income',
    'user_id = ?',
    [userId]
  );
  const declared = profile?.net_monthly_income != null ? Number(profile.net_monthly_income) : null;

  let aaGranted = false;
  try {
    const aa = await db.query(
      `SELECT status FROM ${TABLES.AA_CONSENT_SESSIONS}
       WHERE loan_application_id = ?
       ORDER BY id DESC LIMIT 1`,
      [applicationId]
    );
    aaGranted = String(aa?.status || '').toLowerCase() === 'granted';
  } catch {
    aaGranted = false;
  }

  const bank = await db.query(
    `SELECT analysis_status, fetch_type, salary_credits_count, analysis_report
     FROM ${TABLES.BANK_STATEMENTS}
     WHERE user_id = ?
       AND (loan_application_id = ? OR loan_application_id IS NULL)
     ORDER BY (loan_application_id = ?) DESC, id DESC
     LIMIT 1`,
    [userId, applicationId, applicationId]
  );

  if (bank && String(bank.analysis_status || '').toLowerCase() === 'completed') {
    const report = parseReport(bank.analysis_report);
    const estimated = Number(report.estimated_monthly_income || 0);
    const consistency = Number(report.salary_credit_consistency_pct || 0);
    const fetchType = String(bank.fetch_type || '').toLowerCase();

    if (estimated > 0 && (aaGranted || fetchType === 'aa_fetch' || consistency >= 70)) {
      return {
        verified_monthly_salary: Math.round(estimated * 100) / 100,
        salary_verification_status: 'verified',
        source: aaGranted || fetchType === 'aa_fetch' ? 'aa_bank_analysis' : 'bank_analysis',
        declared_monthly_income: declared,
      };
    }

    // Completed analysis with salary credits but no estimated amount — use declared only if AA granted
    if (aaGranted && declared > 0 && Number(bank.salary_credits_count || 0) > 0) {
      return {
        verified_monthly_salary: Math.round(declared * 100) / 100,
        salary_verification_status: 'verified',
        source: 'aa_declared_with_salary_credits',
        declared_monthly_income: declared,
      };
    }
  }

  return {
    verified_monthly_salary: declared,
    salary_verification_status: 'unverified',
    source: 'declared_only',
    declared_monthly_income: declared,
  };
}

module.exports = { resolveVerifiedIncome };
