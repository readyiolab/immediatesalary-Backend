const db = require('../../../config/database');
const TABLES = require('../../../config/tables');
const { getDbTimestamp } = require('../../../utils/common/helpers');

function num(v) {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : 0;
}

function bandFromScore(score) {
  if (score >= 80) return 'critical';
  if (score >= 55) return 'high';
  if (score >= 30) return 'medium';
  return 'low';
}

/**
 * Explainable rule-based risk score — no opaque ML.
 */
async function computeLoanRisk(loanApplicationId) {
  const loan = await db.query(
    `SELECT id, user_id, application_status
     FROM ${TABLES.LOAN_APPLICATIONS}
     WHERE id = ?`,
    [loanApplicationId]
  );
  if (!loan) throw new Error('Loan not found');

  const overdue = await db.query(
    `SELECT MAX(DATEDIFF(CURDATE(), due_date)) AS overdue_days,
            SUM(CASE WHEN status IN ('pending','overdue','under_review') AND due_date < CURDATE() THEN 1 ELSE 0 END) AS overdue_emis
     FROM ${TABLES.REPAYMENTS}
     WHERE loan_application_id = ?`,
    [loanApplicationId]
  ).catch(() => ({ overdue_days: 0, overdue_emis: 0 }));

  const latePays = await db.query(
    `SELECT COUNT(*) AS cnt
     FROM ${TABLES.REPAYMENTS}
     WHERE loan_application_id = ?
       AND status = 'paid'
       AND payment_date IS NOT NULL
       AND due_date IS NOT NULL
       AND DATE(payment_date) > DATE(due_date)`,
    [loanApplicationId]
  ).catch(() => ({ cnt: 0 }));

  const missedPtp = await db.query(
    `SELECT COUNT(*) AS cnt
     FROM tbl_collection_ptp
     WHERE loan_application_id = ?
       AND status IN ('broken', 'missed', 'expired')`,
    [loanApplicationId]
  ).catch(() => ({ cnt: 0 }));

  const overdueDays = Math.max(0, Number(overdue?.overdue_days || 0));
  const overdueEmis = Math.max(0, Number(overdue?.overdue_emis || 0));
  const latePaymentCount = Math.max(0, Number(latePays?.cnt || 0));
  const missedPtpCount = Math.max(0, Number(missedPtp?.cnt || 0));

  const reasons = [];
  let score = 0;
  if (overdueDays > 0) {
    const pts = Math.min(40, overdueDays * 2);
    score += pts;
    reasons.push({ code: 'OVERDUE_DAYS', label: `${overdueDays} day(s) overdue`, points: pts });
  }
  if (overdueEmis > 0) {
    const pts = Math.min(20, overdueEmis * 10);
    score += pts;
    reasons.push({ code: 'OVERDUE_EMIS', label: `${overdueEmis} overdue EMI(s)`, points: pts });
  }
  if (latePaymentCount > 0) {
    const pts = Math.min(20, latePaymentCount * 5);
    score += pts;
    reasons.push({ code: 'LATE_PAYMENTS', label: `${latePaymentCount} late payment(s)`, points: pts });
  }
  if (missedPtpCount > 0) {
    const pts = Math.min(20, missedPtpCount * 8);
    score += pts;
    reasons.push({ code: 'MISSED_PTP', label: `${missedPtpCount} missed promise(s)`, points: pts });
  }
  if (reasons.length === 0) {
    reasons.push({ code: 'CLEAN', label: 'No overdue, late pay, or missed PTP signals', points: 0 });
  }

  score = Math.min(100, Math.round(score));
  const riskBand = bandFromScore(score);
  const now = getDbTimestamp();

  const existing = await db.query(
    `SELECT id FROM ${TABLES.COLLECTION_CUSTOMER_RISK} WHERE loan_application_id = ?`,
    [loanApplicationId]
  ).catch(() => null);
  const payload = {
    user_id: loan.user_id || null,
    risk_band: riskBand,
    score,
    reasons_json: JSON.stringify(reasons),
    overdue_days: overdueDays,
    missed_ptp_count: missedPtpCount,
    late_payment_count: latePaymentCount,
    computed_at: now,
  };
  if (existing?.id) {
    await db.update(TABLES.COLLECTION_CUSTOMER_RISK, payload, 'id = ?', [existing.id]);
  } else {
    await db.insert(TABLES.COLLECTION_CUSTOMER_RISK, {
      loan_application_id: loanApplicationId,
      ...payload,
    });
  }

  return {
    loanApplicationId,
    riskBand,
    score,
    reasons,
    overdueDays,
    missedPtpCount,
    latePaymentCount,
    computedAt: now,
  };
}

async function getLoanRisk(loanApplicationId) {
  const row = await db.query(
    `SELECT * FROM ${TABLES.COLLECTION_CUSTOMER_RISK} WHERE loan_application_id = ?`,
    [loanApplicationId]
  ).catch(() => null);
  if (!row) return computeLoanRisk(loanApplicationId);
  let reasons = [];
  try {
    reasons = typeof row.reasons_json === 'string' ? JSON.parse(row.reasons_json) : (row.reasons_json || []);
  } catch {
    reasons = [];
  }
  return {
    loanApplicationId,
    riskBand: row.risk_band,
    score: Number(row.score || 0),
    reasons,
    overdueDays: Number(row.overdue_days || 0),
    missedPtpCount: Number(row.missed_ptp_count || 0),
    latePaymentCount: Number(row.late_payment_count || 0),
    computedAt: row.computed_at,
  };
}

module.exports = {
  computeLoanRisk,
  getLoanRisk,
  bandFromScore,
};
