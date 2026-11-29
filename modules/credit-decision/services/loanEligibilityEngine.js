/**
 * Income-Bureau Loan Eligibility Engine
 * assessEligibility(applicationId) — ICR + bureau exposure caps before sanction amount.
 */

const db = require('../../../config/database');
const TABLES = require('../../../config/tables');
const { resolveApplicationRef } = require('../../../utils/loan/resolveApplicationRef');
const { parseBureauTradelines, money } = require('../utils/bureauTradelines');
const { resolveVerifiedIncome } = require('../utils/verifiedIncome');

const ICR_PREFERRED = 6.0;
const ICR_ELIGIBLE = 5.0;
const DEFAULT_MAX_UNSECURED = 4;
const DEFAULT_MAX_ENQUIRIES_30D = 3;

function daysToMonths(tenureDays) {
  const d = Number(tenureDays) || 0;
  return Math.max(1, Math.round((d / 30) * 100) / 100);
}

function annualFromDaily(dailyPct) {
  return money(Number(dailyPct || 0) * 365);
}

/**
 * monthly_interest = amount * (daily_rate_pct / 100) * 30
 */
function monthlyInterestObligation(amount, dailyRatePct) {
  const a = Number(amount) || 0;
  const r = Number(dailyRatePct) || 0;
  return money(a * (r / 100) * 30);
}

/**
 * Max loan such that ICR >= minIcr:
 * salary / monthly_interest >= minIcr
 * monthly_interest = salary / minIcr
 * amount = monthly_interest / (daily_rate/100 * 30)
 */
function incomeEligibleAmount(salary, dailyRatePct, minIcr = ICR_ELIGIBLE) {
  const r = Number(dailyRatePct) || 0;
  if (r <= 0 || !salary || salary <= 0) return 0;
  const maxMonthlyInterest = Number(salary) / minIcr;
  const denom = (r / 100) * 30;
  if (denom <= 0) return 0;
  return money(maxMonthlyInterest / denom);
}

function icrBand(icr) {
  if (icr == null || !Number.isFinite(icr)) return 'decline';
  if (icr >= ICR_PREFERRED) return 'preferred';
  if (icr >= ICR_ELIGIBLE) return 'eligible';
  return 'decline';
}

function assessmentSnapshot(row) {
  return {
    application_id: row.application_id,
    verified_monthly_salary: row.verified_monthly_salary,
    salary_verification_status: row.salary_verification_status,
    proposed_loan_amount: row.proposed_loan_amount,
    proposed_interest_rate: row.proposed_interest_rate,
    proposed_interest_rate_daily: row.proposed_interest_rate_daily,
    proposed_tenure_months: row.proposed_tenure_months,
    proposed_tenure_days: row.proposed_tenure_days,
    proposed_monthly_interest_obligation: row.proposed_monthly_interest_obligation,
    icr_value: row.icr_value,
    icr_band: row.icr_band,
    highest_comparable_bureau_loan: row.highest_comparable_bureau_loan,
    bureau_exposure_check_result: row.bureau_exposure_check_result,
    bureau_tradelines_available: row.bureau_tradelines_available,
    income_eligible_amount: row.income_eligible_amount,
    bureau_eligible_amount: row.bureau_eligible_amount,
    product_max_limit: row.product_max_limit,
    product_min_limit: row.product_min_limit,
    final_eligible_amount: row.final_eligible_amount,
    decision: row.decision,
    decision_reason: row.decision_reason,
    flags: row.flags,
    is_exception: row.is_exception ? 1 : 0,
    exception_approved_by: row.exception_approved_by || null,
    exception_justification: row.exception_justification || null,
  };
}

async function persistAssessment(row, { assessedBy = null, eventType = 'assess' } = {}) {
  const data = assessmentSnapshot(row);
  if (typeof data.flags === 'object') {
    data.flags = JSON.stringify(data.flags || []);
  }

  const updateData = { ...data };
  delete updateData.application_id;

  const connection = await db.beginTransaction();
  try {
    const fields = Object.keys(data).map((k) => `\`${k}\``).join(',');
    const placeholders = Object.keys(data).map(() => '?').join(',');
    const values = Object.values(data);
    const updates = Object.keys(updateData)
      .map((key) => `\`${key}\` = VALUES(\`${key}\`)`)
      .join(', ');

    await connection.execute(
      `INSERT INTO ${TABLES.LOAN_ELIGIBILITY_ASSESSMENT} (${fields}) VALUES (${placeholders})
       ON DUPLICATE KEY UPDATE ${updates}`,
      values
    );

    const audit = {
      ...data,
      event_type: eventType,
      assessed_by: assessedBy,
    };
    const aFields = Object.keys(audit).map((k) => `\`${k}\``).join(',');
    const aPlaceholders = Object.keys(audit).map(() => '?').join(',');
    await connection.execute(
      `INSERT INTO ${TABLES.LOAN_ELIGIBILITY_AUDIT_LOG} (${aFields}) VALUES (${aPlaceholders})`,
      Object.values(audit)
    );

    await db.commit(connection);
  } catch (err) {
    await db.rollback(connection);
    throw err;
  }
}

/**
 * Core assessment.
 * @param {string|number} applicationRef
 * @param {{ assessedBy?: number|null, thresholds?: object }} options
 */
async function assessEligibility(applicationRef, options = {}) {
  const { assessedBy = null, thresholds = {}, rawReportJsonOverride = null } = options;
  const maxUnsecured = thresholds.max_active_unsecured ?? DEFAULT_MAX_UNSECURED;
  const maxEnquiries30d = thresholds.max_enquiries_30d ?? DEFAULT_MAX_ENQUIRIES_30D;

  const applicationId = await resolveApplicationRef(applicationRef);

  const app = await db.query(
    `SELECT id, user_id, product_id, principal_amount, requested_amount,
            approved_amount, tenure_days, applied_interest_rate_daily, interest_rate_per_day
     FROM ${TABLES.LOAN_APPLICATIONS}
     WHERE id = ?
     LIMIT 1`,
    [applicationId]
  );
  if (!app) {
    const err = new Error('Application not found');
    err.statusCode = 404;
    throw err;
  }

  const { getLoanTerms } = require('../../../config/loanTermsDefaults');
  const terms = getLoanTerms();
  const product = {
    max_amount: terms.amount_max,
    min_amount: terms.amount_min,
    default_interest_rate_daily: terms.roi_pct_daily,
  };

  const productMax = money(product.max_amount ?? 50000);
  const productMin = money(product.min_amount ?? 2000);

  const proposedAmount = money(
    app.principal_amount || app.requested_amount || app.approved_amount || 0
  );
  let dailyRate = Number(app.applied_interest_rate_daily);
  if (!Number.isFinite(dailyRate) || dailyRate <= 0) {
    // interest_rate_per_day may be stored as fraction (0.01 = 1%)
    const perDay = Number(app.interest_rate_per_day);
    if (Number.isFinite(perDay) && perDay > 0) {
      dailyRate = perDay <= 0.1 ? perDay * 100 : perDay;
    } else {
      dailyRate = Number(product?.default_interest_rate_daily) || 0;
    }
  }
  const tenureDays = Number(app.tenure_days);

  if (!Number.isFinite(dailyRate) || dailyRate <= 0 || !Number.isFinite(tenureDays) || tenureDays <= 0) {
    const err = new Error('Invalid interest or tenure configuration on application');
    err.statusCode = 400;
    throw err;
  }

  const income = await resolveVerifiedIncome(app.user_id, applicationId);

  const baseRow = {
    application_id: applicationId,
    verified_monthly_salary: income.verified_monthly_salary,
    salary_verification_status: income.salary_verification_status,
    proposed_loan_amount: proposedAmount,
    proposed_interest_rate: annualFromDaily(dailyRate),
    proposed_interest_rate_daily: money(dailyRate),
    proposed_tenure_months: Math.round(daysToMonths(tenureDays)),
    proposed_tenure_days: tenureDays,
    proposed_monthly_interest_obligation: null,
    icr_value: null,
    icr_band: null,
    highest_comparable_bureau_loan: null,
    bureau_exposure_check_result: null,
    bureau_tradelines_available: 0,
    income_eligible_amount: null,
    bureau_eligible_amount: null,
    product_max_limit: productMax,
    product_min_limit: productMin,
    final_eligible_amount: 0,
    decision: 'decline',
    decision_reason: null,
    flags: [],
    is_exception: false,
    exception_approved_by: null,
    exception_justification: null,
  };

  // STEP 1 — Salary verification (AA required for ICR; CRIF-only path continues without it)
  const salaryVerified = income.salary_verification_status === 'verified';
  const salary = Number(income.verified_monthly_salary) || 0;

  // STEP 2 — ICR (only when salary verified via AA/bank)
  const monthlyObligation = monthlyInterestObligation(proposedAmount, dailyRate);
  baseRow.proposed_monthly_interest_obligation = monthlyObligation;

  if (monthlyObligation <= 0) {
    baseRow.decision = 'decline';
    baseRow.decision_reason = 'Invalid interest configuration';
    baseRow.final_eligible_amount = 0;
    await persistAssessment(baseRow, { assessedBy, eventType: 'assess' });
    return toResult(baseRow);
  }

  if (salaryVerified && salary > 0) {
    const icr = money(salary / monthlyObligation);
    baseRow.icr_value = icr;
    baseRow.icr_band = icrBand(icr);
    baseRow.income_eligible_amount = incomeEligibleAmount(salary, dailyRate, ICR_ELIGIBLE);
  } else {
    // AA not live / income unverified — skip ICR cap; amount from CRIF + product
    baseRow.icr_value = null;
    baseRow.icr_band = null;
    baseRow.income_eligible_amount = null;
    baseRow.flags = ['income_pending_aa'];
  }

  // Optional score-band ceiling from BRE config (passed via thresholds.score_band_limit)
  const scoreBandLimit =
    thresholds.score_band_limit != null && Number(thresholds.score_band_limit) > 0
      ? money(thresholds.score_band_limit)
      : null;

  // STEP 3 — Bureau exposure (CRIF)
  let cibil;
  try {
    cibil = await db.query(
      `SELECT id, days_past_due, total_overdue_amount, overdue_accounts_count,
              hard_inquiries_6months, unsecured_loans, active_accounts,
              raw_report_json, verification_status
       FROM ${TABLES.CIBIL_REPORTS}
       WHERE user_id = ?
       ORDER BY id DESC LIMIT 1`,
      [app.user_id]
    );
  } catch (err) {
    baseRow.decision = 'refer_to_credit';
    baseRow.decision_reason = 'Bureau data unavailable';
    baseRow.final_eligible_amount = 0;
    baseRow.flags = [...(baseRow.flags || []), 'bureau_fetch_failed'];
    await persistAssessment(baseRow, { assessedBy, eventType: 'assess' });
    return toResult(baseRow);
  }

  if (!cibil) {
    baseRow.decision = 'refer_to_credit';
    baseRow.decision_reason = 'Bureau data unavailable';
    baseRow.final_eligible_amount = 0;
    baseRow.flags = [...(baseRow.flags || []), 'bureau_missing'];
    await persistAssessment(baseRow, { assessedBy, eventType: 'assess' });
    return toResult(baseRow);
  }

  const tradelines = parseBureauTradelines(
    rawReportJsonOverride || cibil.raw_report_json
  );
  baseRow.bureau_tradelines_available = tradelines.available ? 1 : 0;

  if (!tradelines.available) {
    // Without tradelines, still allow product/request cap when salary unverified (CRIF-only)
    if (!salaryVerified) {
      const caps = [productMax, proposedAmount];
      if (scoreBandLimit != null) caps.push(scoreBandLimit);
      const finalEligible = money(Math.min(...caps.map((v) => money(v))));
      baseRow.bureau_eligible_amount = null;
      baseRow.bureau_exposure_check_result = 'unavailable';
      baseRow.final_eligible_amount = finalEligible;
      baseRow.flags = [...(baseRow.flags || []), 'bureau_tradelines_unavailable'];
      if (finalEligible < productMin) {
        baseRow.decision = 'decline';
        baseRow.decision_reason = `Final eligible amount ₹${finalEligible} below product minimum ₹${productMin}`;
      } else if (finalEligible < proposedAmount) {
        baseRow.decision = 'reduce';
        baseRow.decision_reason = `Eligible amount capped to ₹${finalEligible} (product max ₹${productMax}; CRIF tradelines unavailable; income pending AA)`;
      } else {
        baseRow.decision = 'auto_approve';
        baseRow.decision_reason = `Proposed amount ₹${proposedAmount} within product cap (CRIF tradelines unavailable; income pending AA)`;
      }
      await persistAssessment(baseRow, { assessedBy, eventType: 'assess' });
      return toResult(baseRow);
    }

    baseRow.decision = 'refer_to_credit';
    baseRow.decision_reason = 'Bureau data unavailable';
    baseRow.final_eligible_amount = 0;
    baseRow.flags = [...(baseRow.flags || []), 'bureau_tradelines_unavailable'];
    await persistAssessment(baseRow, { assessedBy, eventType: 'assess' });
    return toResult(baseRow);
  }

  const flags = [...(baseRow.flags || [])];
  const dpd = Number(cibil.days_past_due || 0);
  const overdueAmt = Number(cibil.total_overdue_amount || 0);
  const overdueCount = Number(cibil.overdue_accounts_count || 0);
  if (dpd > 0 || overdueAmt > 0 || overdueCount > 0) {
    flags.push('significant_overdue_dpd');
  }

  const activeUnsecured =
    tradelines.activeUnsecuredCount || Number(cibil.unsecured_loans || 0);
  if (activeUnsecured > maxUnsecured) {
    flags.push('excessive_active_unsecured');
  }

  // No dedicated 30-day enquiry column — approximate from 6-month hard inquiries
  const hard6 = Number(cibil.hard_inquiries_6months || 0);
  if (hard6 > maxEnquiries30d * 2) {
    flags.push('recent_excessive_enquiries');
  }

  const hasComparable = tradelines.comparable.length > 0;
  baseRow.highest_comparable_bureau_loan = hasComparable
    ? tradelines.highestComparable
    : null;

  if (!hasComparable) {
    // Thin file — bureau rule non-binding; use income cap when available else product max
    baseRow.bureau_eligible_amount =
      baseRow.income_eligible_amount != null ? baseRow.income_eligible_amount : productMax;
    baseRow.bureau_exposure_check_result = 'pass';
  } else {
    baseRow.bureau_eligible_amount = money(tradelines.highestComparable);
    if (proposedAmount > baseRow.bureau_eligible_amount) {
      baseRow.bureau_exposure_check_result = 'reduce';
    } else {
      baseRow.bureau_exposure_check_result = 'pass';
    }
  }

  // STEP 4 — Combine
  const caps = [baseRow.bureau_eligible_amount, productMax, proposedAmount];
  if (baseRow.income_eligible_amount != null) {
    caps.unshift(baseRow.income_eligible_amount);
  }
  if (scoreBandLimit != null) {
    caps.push(scoreBandLimit);
  }
  const finalEligible = money(Math.min(...caps.map((v) => money(v))));
  baseRow.final_eligible_amount = finalEligible;
  baseRow.flags = flags;

  let decision;
  let reason;
  const icr = baseRow.icr_value;

  if (flags.includes('significant_overdue_dpd') || flags.includes('excessive_active_unsecured')) {
    decision = 'refer_to_credit';
    reason = `Secondary bureau flag(s): ${flags.filter((f) => f !== 'income_pending_aa').join(', ')}`;
  } else if (flags.includes('recent_excessive_enquiries') || flags.includes('risk_review')) {
    decision = 'refer_to_credit';
    reason = `Bureau risk review required: ${flags.filter((f) => f !== 'income_pending_aa').join(', ')}`;
  } else if (finalEligible < productMin) {
    decision = 'decline';
    reason = `Final eligible amount ₹${finalEligible} below product minimum ₹${productMin}`;
  } else if (finalEligible < proposedAmount) {
    decision = 'reduce';
    reason = salaryVerified
      ? `Eligible amount capped to ₹${finalEligible} (income ₹${baseRow.income_eligible_amount}, bureau ₹${baseRow.bureau_eligible_amount}, product max ₹${productMax})`
      : `Eligible amount capped to ₹${finalEligible} (bureau ₹${baseRow.bureau_eligible_amount}, product max ₹${productMax}; income cap pending AA)`;
  } else {
    decision = 'auto_approve';
    reason = salaryVerified
      ? `Proposed amount ₹${proposedAmount} within income and bureau caps (ICR ${icr}, band ${baseRow.icr_band})`
      : `Proposed amount ₹${proposedAmount} within CRIF/product caps (income cap pending AA)`;
  }

  // If ICR band was decline but we still have a reducible amount above min, keep reduce path
  if (salaryVerified && baseRow.icr_band === 'decline' && decision === 'auto_approve') {
    decision = 'reduce';
    reason = `ICR ${icr} below preferred; amount limited to income-eligible ₹${baseRow.income_eligible_amount}`;
  }

  baseRow.decision = decision;
  baseRow.decision_reason = reason;

  await persistAssessment(baseRow, { assessedBy, eventType: 'assess' });
  return toResult(baseRow);
}

function toResult(row) {
  const flags = typeof row.flags === 'string' ? JSON.parse(row.flags || '[]') : row.flags || [];
  return {
    decision: row.decision,
    final_eligible_amount: row.final_eligible_amount,
    icr_value: row.icr_value,
    icr_band: row.icr_band,
    income_eligible_amount: row.income_eligible_amount,
    bureau_eligible_amount: row.bureau_eligible_amount,
    highest_comparable_bureau_loan: row.highest_comparable_bureau_loan,
    flags,
    decision_reason: row.decision_reason,
    product_max_limit: row.product_max_limit,
    product_min_limit: row.product_min_limit,
    proposed_loan_amount: row.proposed_loan_amount,
    salary_verification_status: row.salary_verification_status,
    verified_monthly_salary: row.verified_monthly_salary,
    bureau_exposure_check_result: row.bureau_exposure_check_result,
    application_id: row.application_id,
  };
}

async function getEligibility(applicationRef) {
  const applicationId = await resolveApplicationRef(applicationRef);
  const latest = await db.select(
    TABLES.LOAN_ELIGIBILITY_ASSESSMENT,
    '*',
    'application_id = ?',
    [applicationId]
  );
  const history = await db.selectAll(
    TABLES.LOAN_ELIGIBILITY_AUDIT_LOG,
    '*',
    'application_id = ?',
    [applicationId],
    'ORDER BY assessed_at DESC, id DESC'
  );
  return {
    assessment: latest
      ? {
          ...latest,
          flags:
            typeof latest.flags === 'string'
              ? JSON.parse(latest.flags || '[]')
              : latest.flags || [],
        }
      : null,
    audit_history: (history || []).map((h) => ({
      ...h,
      flags: typeof h.flags === 'string' ? JSON.parse(h.flags || '[]') : h.flags || [],
    })),
  };
}

/**
 * Credit-team exception override.
 */
async function approveException(applicationRef, { overrideAmount, justification, adminId }) {
  if (!justification || String(justification).trim().length < 20) {
    const err = new Error('Justification must be at least 20 characters');
    err.statusCode = 400;
    throw err;
  }
  const amount = money(overrideAmount);
  if (!(amount > 0)) {
    const err = new Error('override_amount must be a positive number');
    err.statusCode = 400;
    throw err;
  }

  const applicationId = await resolveApplicationRef(applicationRef);
  let existing = await db.select(
    TABLES.LOAN_ELIGIBILITY_ASSESSMENT,
    '*',
    'application_id = ?',
    [applicationId]
  );

  if (!existing) {
    await assessEligibility(applicationId, { assessedBy: adminId });
    existing = await db.select(
      TABLES.LOAN_ELIGIBILITY_ASSESSMENT,
      '*',
      'application_id = ?',
      [applicationId]
    );
  }
  if (!existing) {
    const err = new Error('Eligibility assessment not found');
    err.statusCode = 404;
    throw err;
  }

  const originalAmount = existing.final_eligible_amount;
  const row = {
    ...existing,
    final_eligible_amount: amount,
    decision: 'auto_approve',
    decision_reason: `Exception override: original ₹${originalAmount} → ₹${amount}. ${String(justification).trim()}`,
    is_exception: true,
    exception_approved_by: adminId,
    exception_justification: String(justification).trim(),
    flags:
      typeof existing.flags === 'string'
        ? JSON.parse(existing.flags || '[]')
        : existing.flags || [],
  };
  if (!Array.isArray(row.flags)) row.flags = [];
  if (!row.flags.includes('exception_override')) row.flags.push('exception_override');

  await persistAssessment(row, { assessedBy: adminId, eventType: 'exception' });
  return {
    ...toResult(row),
    original_eligible_amount: originalAmount,
    is_exception: true,
    exception_justification: row.exception_justification,
    exception_approved_by: adminId,
  };
}

async function listExceptions({ from = null, to = null, page = 1, limit = 20 } = {}) {
  const offset = (Math.max(1, page) - 1) * Math.min(100, Math.max(1, limit));
  const lim = Math.min(100, Math.max(1, limit));
  const where = ['e.is_exception = 1'];
  const params = [];
  if (from) {
    where.push('e.updated_at >= ?');
    params.push(from);
  }
  if (to) {
    where.push('e.updated_at <= ?');
    params.push(`${to} 23:59:59`);
  }
  const whereSql = where.join(' AND ');

  const countRow = await db.query(
    `SELECT COUNT(*) AS total FROM ${TABLES.LOAN_ELIGIBILITY_ASSESSMENT} e WHERE ${whereSql}`,
    params
  );

  const rows = await db.queryAll(
    `SELECT e.*, a.full_name AS approver_name, a.email AS approver_email,
            r.role_code AS approver_role, la.lead_id, la.loan_account_number
     FROM ${TABLES.LOAN_ELIGIBILITY_ASSESSMENT} e
     LEFT JOIN ${TABLES.ADMINS} a ON a.id = e.exception_approved_by
     LEFT JOIN ${TABLES.ROLES} r ON r.id = a.role_id
     LEFT JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = e.application_id
     WHERE ${whereSql}
     ORDER BY e.updated_at DESC
     LIMIT ${lim} OFFSET ${offset}`,
    params
  );

  return {
    total: Number(countRow?.total || 0),
    page: Math.max(1, page),
    limit: lim,
    items: (rows || []).map((r) => ({
      application_id: r.application_id,
      application_number: r.loan_account_number || r.lead_id || null,
      lead_id: r.lead_id || null,
      loan_account_number: r.loan_account_number || null,
      override_amount: r.final_eligible_amount,
      original_proposed_amount: r.proposed_loan_amount,
      income_eligible_amount: r.income_eligible_amount,
      bureau_eligible_amount: r.bureau_eligible_amount,
      justification: r.exception_justification,
      approver_id: r.exception_approved_by,
      approver_name: r.approver_name,
      approver_email: r.approver_email,
      approver_role: r.approver_role,
      decision_reason: r.decision_reason,
      updated_at: r.updated_at,
      created_at: r.created_at,
    })),
  };
}

module.exports = {
  assessEligibility,
  getEligibility,
  approveException,
  listExceptions,
  monthlyInterestObligation,
  incomeEligibleAmount,
  icrBand,
  ICR_PREFERRED,
  ICR_ELIGIBLE,
  money,
};
