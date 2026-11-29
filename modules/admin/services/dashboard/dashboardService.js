const { db, TABLES } = require('../shared/shared');
const { PENAL_INTEREST_RATE, CASH_IN_ENTRY_TYPES_SQL } = require('../../../../config/constants');

function pctChange(current, previous) {
  const curr = Number(current) || 0;
  const prev = Number(previous) || 0;
  if (prev === 0) return curr > 0 ? 100 : 0;
  return Number((((curr - prev) / prev) * 100).toFixed(1));
}

/** Same gross-sanction expression as analyticsService._sanctionAmountExpr */
function sanctionAmountExpr(alias = 'a') {
  const p = alias ? `${alias}.` : '';
  return `CASE
    WHEN COALESCE(${p}approved_amount, 0) > 0 THEN ${p}approved_amount
    WHEN COALESCE(${p}recommended_loan_amount, 0) > 0 THEN ${p}recommended_loan_amount
    WHEN COALESCE(${p}principal_amount, 0) > 0 THEN ${p}principal_amount
    WHEN COALESCE(${p}disbursement_amount, 0) > 0
      THEN ${p}disbursement_amount + COALESCE(${p}total_deductions, 0)
    ELSE 0
  END`;
}

/** Lifetime disbursed portfolio (matches Loan Book closed/disbursed set). */
const PORTFOLIO_DISBURSED_STATUSES = ['disbursed', 'closed', 'closed_without_full_penalty', 'settlement_closed'];
const PORTFOLIO_DISBURSED_STATUSES_SQL = `(${PORTFOLIO_DISBURSED_STATUSES.map((s) => `'${s}'`).join(', ')})`;
const PORTFOLIO_DISBURSED_STATUS_SET = new Set(PORTFOLIO_DISBURSED_STATUSES);

/** Loans that may still have pending EMIs — exclude settlement_closed. */
const OUTSTANDING_LOAN_STATUSES = "('disbursed', 'closed')";

const SANCTIONED_STATUSES = [
  'approved', 'offer_sent', 'offer_accepted',
  'video_declaration_pending', 'video_declaration_submitted',
  'esign_pending', 'esign_completed', 'mandate_pending', 'payment_pending',
  'disbursed', 'closed', 'closed_without_full_penalty', 'settlement_closed',
];

const SANCTIONED_STATUSES_SQL = SANCTIONED_STATUSES.map((s) => `'${s}'`).join(', ');

let DASHBOARD_STATS_L1 = null;
let DASHBOARD_STATS_L1_TS = 0;
// Align with route cacheMiddleware(120); full-table GROUP BY is expensive at 1000+ apps.
const DASHBOARD_L1_TTL_MS = 120_000;

function clearDashboardStatsCache() {
  DASHBOARD_STATS_L1 = null;
  DASHBOARD_STATS_L1_TS = 0;
}

module.exports = {
  clearDashboardStatsCache,

  async getDashboardStats(roleId = null, adminId = null, options = {}) {
    if (!options.bypassCache && DASHBOARD_STATS_L1 && (Date.now() - DASHBOARD_STATS_L1_TS < DASHBOARD_L1_TTL_MS)) {
      return { ...DASHBOARD_STATS_L1, roleId };
    }

    try {
      const [
        statusCountsRows,
        ledgerRecoveryRow,
        outstandingRow,
        monthlyDisbursedRow,
        userStatsRow,
      ] = await Promise.all([
        // 1. Consolidated Loan Applications Aggregation (Statuses, Sanction Volume, Net Disbursed, Deductions, Expected Repayment)
        db.queryAll(`
          SELECT
            application_status,
            COUNT(*) AS count,
            COALESCE(SUM(disbursement_amount), 0) AS total_disbursed,
            COALESCE(SUM(total_repayment_amount), 0) AS total_expected_repayment,
            COALESCE(SUM(COALESCE(total_deductions, 0)), 0) AS total_deductions,
            COALESCE(SUM(${sanctionAmountExpr('')}), 0) AS sanctioned_amount,
            COALESCE(SUM(
              CASE
                WHEN application_status IN ${PORTFOLIO_DISBURSED_STATUSES_SQL}
                  THEN COALESCE(disbursement_amount, 0)
                ELSE ${sanctionAmountExpr('')}
              END
            ), 0) AS total_amount
          FROM ${TABLES.LOAN_APPLICATIONS}
          GROUP BY application_status
        `).catch(() => []),

        // 2. Consolidated Recovered Ledger (Lifetime + This Month + Last Month)
        db.query(`
          SELECT
            COALESCE(SUM(debit), 0) AS total_repaid,
            COALESCE(SUM(CASE
              WHEN created_at >= DATE_FORMAT(CURDATE(), '%Y-%m-01')
              THEN debit ELSE 0 END), 0) AS this_month,
            COALESCE(SUM(CASE
              WHEN created_at >= DATE_FORMAT(DATE_SUB(CURDATE(), INTERVAL 1 MONTH), '%Y-%m-01')
               AND created_at < DATE_FORMAT(CURDATE(), '%Y-%m-01')
              THEN debit ELSE 0 END), 0) AS last_month
          FROM tbl_ledger_entries
          WHERE entry_type IN (${CASH_IN_ENTRY_TYPES_SQL})
            AND account_name = 'Cash_At_Bank'
        `).catch(() => ({ total_repaid: 0, this_month: 0, last_month: 0 })),

        // 3. Pending outstanding — unpaid EMIs on live/closed loans only (not settlement_closed)
        db.query(`
          SELECT
            COALESCE(SUM(r.amount), 0) AS outstanding_principal,
            COALESCE(SUM(
              CASE
                WHEN r.due_date < CURDATE()
                  THEN r.amount * ${PENAL_INTEREST_RATE} * DATEDIFF(CURDATE(), r.due_date)
                ELSE COALESCE(r.penalty_component, 0)
              END
            ), 0) AS outstanding_penalty
          FROM ${TABLES.REPAYMENTS} r
          INNER JOIN ${TABLES.LOAN_APPLICATIONS} la ON r.loan_application_id = la.id
          WHERE r.status = 'pending'
            AND la.application_status IN ${OUTSTANDING_LOAN_STATUSES}
        `).catch(() => ({ outstanding_principal: 0, outstanding_penalty: 0 })),

        // 4. Disbursed this month vs last month (include settlement_closed lifetime portfolio)
        db.query(`
          SELECT
            COALESCE(SUM(CASE
              WHEN disbursed_at >= DATE_FORMAT(CURDATE(), '%Y-%m-01')
              THEN disbursement_amount ELSE 0 END), 0) AS this_month,
            COALESCE(SUM(CASE
              WHEN disbursed_at >= DATE_FORMAT(DATE_SUB(CURDATE(), INTERVAL 1 MONTH), '%Y-%m-01')
               AND disbursed_at < DATE_FORMAT(CURDATE(), '%Y-%m-01')
              THEN disbursement_amount ELSE 0 END), 0) AS last_month
          FROM ${TABLES.LOAN_APPLICATIONS}
          WHERE application_status IN ${PORTFOLIO_DISBURSED_STATUSES_SQL}
            AND disbursed_at >= DATE_FORMAT(DATE_SUB(CURDATE(), INTERVAL 1 MONTH), '%Y-%m-01')
        `).catch(() => ({ this_month: 0, last_month: 0 })),

        // 5. User counts
        db.query(`
          SELECT
            COUNT(*) AS total_users,
            COALESCE(SUM(CASE WHEN LOWER(status) = 'active' THEN 1 ELSE 0 END), 0) AS active_users
          FROM ${TABLES.USERS}
          WHERE role = 'user' OR role IS NULL
        `).catch(() => ({ total_users: 0, active_users: 0 })),
      ]);

      let totalDisbursed = 0;
      let totalExpected = 0;
      let totalPfDeducted = 0;
      let totalSanctionedAmount = 0;
      let sanctionedCases = 0;

      const byStatus = {};
      const byStatusAmount = {};
      let totalCases = 0;
      let totalCaseAmount = 0;

      (Array.isArray(statusCountsRows) ? statusCountsRows : []).forEach((row) => {
        const statusKey = String(row?.application_status || '').toLowerCase().trim();
        const cnt = parseInt(row?.count, 10) || 0;
        const amt = parseFloat(row?.total_amount) || 0;
        const sanctionedAmt = parseFloat(row?.sanctioned_amount) || 0;
        const disbAmt = parseFloat(row?.total_disbursed) || 0;
        const expAmt = parseFloat(row?.total_expected_repayment) || 0;
        const dedAmt = parseFloat(row?.total_deductions) || 0;

        if (statusKey) {
          byStatus[statusKey] = (byStatus[statusKey] || 0) + cnt;
          byStatusAmount[statusKey] = (byStatusAmount[statusKey] || 0) + amt;
          totalCases += cnt;
          totalCaseAmount += amt;

          if (PORTFOLIO_DISBURSED_STATUS_SET.has(statusKey)) {
            totalDisbursed += disbAmt;
            totalExpected += expAmt;
            totalPfDeducted += dedAmt;
          }

          if (SANCTIONED_STATUSES.includes(statusKey)) {
            totalSanctionedAmount += sanctionedAmt;
            sanctionedCases += cnt;
          }
        }
      });

      const draftCases = byStatus['draft'] || 0;
      const draftAmount = byStatusAmount['draft'] || 0;

      const submittedCases = byStatus['submitted'] || 0;
      const submittedAmount = byStatusAmount['submitted'] || 0;

      // Disbursed Cases = active + closed + settlement_closed (matches Loan Book portfolio)
      const closedCases = byStatus['closed'] || 0;
      const closedAmount = byStatusAmount['closed'] || 0;
      const settlementClosedCases = byStatus['settlement_closed'] || 0;
      const settlementClosedAmount = byStatusAmount['settlement_closed'] || 0;
      const disbursedOnlyCases = byStatus['disbursed'] || 0;
      const disbursedOnlyAmount = byStatusAmount['disbursed'] || 0;
      const disbursedCases = disbursedOnlyCases + closedCases + settlementClosedCases;
      const disbursedAmount = disbursedOnlyAmount + closedAmount + settlementClosedAmount;

      const rejectedCases =
        (byStatus['rejected'] || 0) +
        (byStatus['offer_rejected'] || 0) +
        (byStatus['video_declaration_rejected'] || 0);
      const rejectedAmount =
        (byStatusAmount['rejected'] || 0) +
        (byStatusAmount['offer_rejected'] || 0) +
        (byStatusAmount['video_declaration_rejected'] || 0);

      const approvedCases =
        (byStatus['approved'] || 0) +
        (byStatus['offer_sent'] || 0) +
        (byStatus['offer_accepted'] || 0);
      const approvedAmount =
        (byStatusAmount['approved'] || 0) +
        (byStatusAmount['offer_sent'] || 0) +
        (byStatusAmount['offer_accepted'] || 0);

      const readyForDisbursalCases = byStatus['payment_pending'] || 0;
      const readyForDisbursalAmount = byStatusAmount['payment_pending'] || 0;

      const inReviewCases =
        (byStatus['under_review'] || 0) +
        (byStatus['pending_eligibility'] || 0) +
        (byStatus['pending_pd'] || 0) +
        (byStatus['recommended'] || 0) +
        (byStatus['returned_to_credit_manager'] || 0) +
        (byStatus['video_declaration_pending'] || 0) +
        (byStatus['video_declaration_submitted'] || 0) +
        (byStatus['esign_pending'] || 0) +
        (byStatus['esign_completed'] || 0) +
        (byStatus['mandate_pending'] || 0);
      const inReviewAmount =
        (byStatusAmount['under_review'] || 0) +
        (byStatusAmount['pending_eligibility'] || 0) +
        (byStatusAmount['pending_pd'] || 0) +
        (byStatusAmount['recommended'] || 0) +
        (byStatusAmount['returned_to_credit_manager'] || 0) +
        (byStatusAmount['video_declaration_pending'] || 0) +
        (byStatusAmount['video_declaration_submitted'] || 0) +
        (byStatusAmount['esign_pending'] || 0) +
        (byStatusAmount['esign_completed'] || 0) +
        (byStatusAmount['mandate_pending'] || 0);

      const defaultedCases = byStatus['defaulted'] || 0;

      const nonDraftCases = Math.max(0, totalCases - draftCases);
      const conversionRate = nonDraftCases > 0
        ? Number(((disbursedCases / nonDraftCases) * 100).toFixed(1))
        : 0;
      const rejectionRate = nonDraftCases > 0
        ? Number(((rejectedCases / nonDraftCases) * 100).toFixed(1))
        : 0;
      const approvalRate = nonDraftCases > 0
        ? Number((((approvedCases + disbursedCases) / nonDraftCases) * 100).toFixed(1))
        : 0;
      const totalRepaid = parseFloat(ledgerRecoveryRow?.total_repaid || 0);
      const outstanding =
        parseFloat(outstandingRow?.outstanding_principal || 0) +
        parseFloat(outstandingRow?.outstanding_penalty || 0);

      const thisMonthDisbursed = Number(monthlyDisbursedRow?.this_month || 0);
      const lastMonthDisbursed = Number(monthlyDisbursedRow?.last_month || 0);
      const thisMonthRecovered = Number(ledgerRecoveryRow?.this_month || 0);
      const lastMonthRecovered = Number(ledgerRecoveryRow?.last_month || 0);

      const disbursedChange = pctChange(thisMonthDisbursed, lastMonthDisbursed);
      const recoveredChange = pctChange(thisMonthRecovered, lastMonthRecovered);
      const disbursedDelta = Math.abs(thisMonthDisbursed - lastMonthDisbursed);
      const recoveredDelta = Math.abs(thisMonthRecovered - lastMonthRecovered);

      const recoveryDenom = totalExpected > 0 ? totalExpected : totalDisbursed;
      const recoveryRate = recoveryDenom > 0
        ? Number(((totalRepaid / recoveryDenom) * 100).toFixed(1))
        : 0;

      const dashboardPayload = {
        amounts: {
          totalDisbursed,
          totalPfDeducted,
          totalRepaid,
          outstanding,
          repaymentPending: outstanding,
          totalSanctionedAmount,
          recoveryRate,
          disbursedChange,
          recoveredChange,
          disbursedDelta,
          recoveredDelta,
          disbursedThisMonth: thisMonthDisbursed,
          recoveredThisMonth: thisMonthRecovered,
        },
        applications: {
          total: totalCases,
          totalAmount: totalCaseAmount,
          totalSanctionedAmount,
          sanctionedCases,
          draft: draftCases,
          draftAmount,
          submitted: submittedCases,
          submittedAmount,
          inReview: inReviewCases,
          inReviewAmount,
          approved: approvedCases,
          approvedAmount,
          disbursed: disbursedCases,
          disbursedAmount,
          readyForDisbursal: readyForDisbursalCases,
          readyForDisbursalAmount,
          rejected: rejectedCases,
          rejectedAmount,
          closed: closedCases,
          closedAmount,
          defaulted: defaultedCases,
          conversionRate,
          rejectionRate,
          approvalRate,
          byStatus,
          byStatusAmount,
        },
        users: {
          total: parseInt(userStatsRow?.total_users, 10) || 0,
          active: parseInt(userStatsRow?.active_users, 10) || 0,
        },
        recentApplications: [],
        roleId,
      };

      DASHBOARD_STATS_L1 = dashboardPayload;
      DASHBOARD_STATS_L1_TS = Date.now();
      return dashboardPayload;
    } catch (error) {
      console.error('Dashboard stats error:', error);
      return {
        users: { total: 0, active: 0, eligible: 0, inProgress: 0 },
        applications: {
          total: 0,
          totalAmount: 0,
          draft: 0,
          draftAmount: 0,
          submitted: 0,
          submittedAmount: 0,
          inReview: 0,
          inReviewAmount: 0,
          approved: 0,
          approvedAmount: 0,
          disbursed: 0,
          disbursedAmount: 0,
          readyForDisbursal: 0,
          readyForDisbursalAmount: 0,
          rejected: 0,
          rejectedAmount: 0,
          closed: 0,
          closedAmount: 0,
          defaulted: 0,
          conversionRate: 0,
          rejectionRate: 0,
          approvalRate: 0,
          byStatus: {},
          byStatusAmount: {},
        },
        amounts: { totalDisbursed: 0, totalPfDeducted: 0, totalRepaid: 0, outstanding: 0 },
        recentApplications: [],
        roleId,
      };
    }
  },

  async getTelecallerDashboardStats(adminId) {
    const callsToday = await db.query(`
      SELECT COUNT(*) as count
      FROM tbl_call_logs
      WHERE admin_id = ? AND created_at >= CURDATE() AND created_at < CURDATE() + INTERVAL 1 DAY
    `, [adminId]);

    const conversions = await db.query(`
      SELECT COUNT(DISTINCT target_id) as count
      FROM tbl_admin_activity_logs
      WHERE admin_id = ?
      AND target_table = 'tbl_loan_applications'
      AND action_type IN ('UPDATE_LOAN_STATUS', 'SUBMIT_ASSISTED_APPLICATION', 'UPDATE_ASSISTED_APPLICATION')
      AND created_at >= CURDATE() AND created_at < CURDATE() + INTERVAL 1 DAY
    `, [adminId]);

    let dailyTarget = 50;
    try {
      const target = await db.query(`SELECT daily_target FROM tbl_admins WHERE id = ?`, [adminId]);
      if (target && target.daily_target) {
        dailyTarget = target.daily_target;
      }
    } catch (err) {
      console.error(`[AdminDashboard] Error fetching daily_target for admin ${adminId}:`, err.message);
    }

    return {
      callsToday: callsToday?.count || 0,
      conversionsToday: conversions?.count || 0,
      dailyTarget,
    };
  },
};
