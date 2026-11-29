const { db, TABLES } = require('../../../admin/services/shared/shared');
const moment = require('moment');
const { PENAL_INTEREST_RATE, CASH_IN_ENTRY_TYPES_SQL } = require('../../../../config/constants');

/** Lifetime disbursed portfolio — include settlement_closed (matches Loan Book / dashboard). */
const PORTFOLIO_DISBURSED_STATUSES_SQL = "('disbursed', 'closed', 'closed_without_full_penalty', 'settlement_closed')";
/** Loans that may still have unpaid EMIs. */
const OUTSTANDING_LOAN_STATUSES_SQL = "('disbursed', 'closed')";
const SYSTEM_CLOSED_STATUSES_SQL = "('closed', 'closed_without_full_penalty', 'settlement_closed')";

class AnalyticsService {
  /**
   * Best-effort gross sanction amount per loan (handles legacy rows with 0 approved_amount).
   */
  _sanctionAmountExpr(alias = 'a') {
    return `CASE
      WHEN COALESCE(${alias}.approved_amount, 0) > 0 THEN ${alias}.approved_amount
      WHEN COALESCE(${alias}.recommended_loan_amount, 0) > 0 THEN ${alias}.recommended_loan_amount
      WHEN COALESCE(${alias}.principal_amount, 0) > 0 THEN ${alias}.principal_amount
      WHEN COALESCE(${alias}.disbursement_amount, 0) > 0
        THEN ${alias}.disbursement_amount + COALESCE(${alias}.total_deductions, 0)
      ELSE 0
    END`;
  }

  _dateRange(start, end) {
    return {
      start: `${moment(start).format('YYYY-MM-DD')} 00:00:00`,
      end: `${moment(end).format('YYYY-MM-DD')} 23:59:59`,
    };
  }

  /**
   * Helper to get growth rate percentage
   */
  _getGrowthRate(current, previous) {
    if (previous === 0) return current > 0 ? 100 : 0;
    return (((current - previous) / previous) * 100).toFixed(1);
  }

  /**
   * Get comprehensive operational metrics for a date range
   * Supports advanced filters: status, state, amountMin, amountMax
   */
  async getOperationsMetrics(startDate, endDate, advancedFilters = {}) {
    try {
      const now = new Date();
      const currentStart = startDate ? new Date(startDate) : new Date(new Date().setDate(now.getDate() - 30));
      const currentEnd = endDate ? new Date(endDate) : now;

      const diffMs = currentEnd - currentStart;
      const prevStart = new Date(currentStart.getTime() - diffMs);
      const prevEnd = currentStart;

      let extraWhere = '';
      const extraParams = [];
      if (advancedFilters.status) {
        extraWhere += ` AND a.application_status = ?`;
        extraParams.push(advancedFilters.status);
      }
      if (advancedFilters.amountMin) {
        extraWhere += ` AND a.principal_amount >= ?`;
        extraParams.push(parseFloat(advancedFilters.amountMin));
      }
      if (advancedFilters.amountMax) {
        extraWhere += ` AND a.principal_amount <= ?`;
        extraParams.push(parseFloat(advancedFilters.amountMax));
      }

      const fetchMetrics = async (start, end) => {
        const { start: s, end: e } = this._dateRange(start, end);

        const apps = await db.queryAll(`
          SELECT 
            COUNT(*) as total,
            COUNT(CASE WHEN application_status IN ${PORTFOLIO_DISBURSED_STATUSES_SQL} THEN 1 END) as disbursed,
            COUNT(CASE WHEN application_status = 'rejected' THEN 1 END) as rejected
          FROM ${TABLES.LOAN_APPLICATIONS} a
          WHERE a.created_at BETWEEN ? AND ? ${extraWhere}
        `, [s, e, ...extraParams]);

        const financial = await db.queryAll(`
          SELECT 
            COALESCE(SUM(disbursement_amount), 0) as disbursed_volume,
            COALESCE(SUM(total_deductions), 0) as deductions,
            COALESCE(SUM(JSON_EXTRACT(fee_breakdown, '$._calculated.total_fees')), 0) as total_fees,
            COALESCE(SUM(JSON_EXTRACT(fee_breakdown, '$._calculated.gst_on_fees')), 0) as gst
          FROM ${TABLES.LOAN_APPLICATIONS}
          WHERE application_status IN ${PORTFOLIO_DISBURSED_STATUSES_SQL}
          AND disbursed_at BETWEEN ? AND ?
        `, [s, e]);

        const tat = await db.queryAll(`
          SELECT AVG(TIMESTAMPDIFF(HOUR, created_at, disbursed_at)) as avg_tat
          FROM ${TABLES.LOAN_APPLICATIONS}
          WHERE application_status IN ${PORTFOLIO_DISBURSED_STATUSES_SQL}
          AND disbursed_at BETWEEN ? AND ?
        `, [s, e]);

        return {
          totalApps: apps[0]?.total || 0,
          disbursedApps: apps[0]?.disbursed || 0,
          rejectedApps: apps[0]?.rejected || 0,
          disbursedVolume: parseFloat(financial[0]?.disbursed_volume || 0),
          deductions: parseFloat(financial[0]?.deductions || 0),
          totalFees: parseFloat(financial[0]?.total_fees || 0),
          gst: parseFloat(financial[0]?.gst || 0),
          avgTat: parseFloat(tat[0]?.avg_tat || 0),
          conversion: apps[0]?.total > 0 ? (apps[0].disbursed / apps[0].total) * 100 : 0
        };
      };

      const [current, previous] = await Promise.all([
        fetchMetrics(currentStart, currentEnd),
        fetchMetrics(prevStart, prevEnd)
      ]);

      const { start: s, end: e } = this._dateRange(currentStart, currentEnd);

      let regionalWhere = `a.created_at BETWEEN ? AND ? AND p.state IS NOT NULL AND p.state != ''`;
      const regionalParams = [s, e];
      if (advancedFilters.state) {
        regionalWhere += ` AND p.state = ?`;
        regionalParams.push(advancedFilters.state);
      }

      const [
        retentionData,
        regionalStats,
        sanctionedData,
        collectionsData,
        interestCollectedData,
      ] = await Promise.all([
        db.queryAll(
          `SELECT
             COUNT(DISTINCT CASE WHEN NOT EXISTS (
               SELECT 1 FROM ${TABLES.LOAN_APPLICATIONS} prior
               WHERE prior.user_id = a.user_id
                 AND prior.application_status IN ${PORTFOLIO_DISBURSED_STATUSES_SQL}
                 AND prior.created_at < a.created_at
             ) THEN a.user_id END) AS new_borrowers,
             COUNT(DISTINCT CASE WHEN EXISTS (
               SELECT 1 FROM ${TABLES.LOAN_APPLICATIONS} prior
               WHERE prior.user_id = a.user_id
                 AND prior.application_status IN ${PORTFOLIO_DISBURSED_STATUSES_SQL}
                 AND prior.created_at < a.created_at
             ) THEN a.user_id END) AS repeat_borrowers
           FROM ${TABLES.LOAN_APPLICATIONS} a
           WHERE a.created_at BETWEEN ? AND ?
             AND a.user_id IS NOT NULL
             ${extraWhere}`,
          [s, e, ...extraParams]
        ),
        db.queryAll(
          `SELECT 
             p.state, 
             COUNT(a.id) as application_count, 
             COALESCE(SUM(CASE WHEN a.application_status IN ${PORTFOLIO_DISBURSED_STATUSES_SQL} THEN a.disbursement_amount ELSE 0 END), 0) as disbursed_volume
           FROM ${TABLES.LOAN_APPLICATIONS} a
           LEFT JOIN ${TABLES.USER_PROFILES} p ON a.user_id = p.user_id
           WHERE ${regionalWhere}
           GROUP BY p.state ORDER BY disbursed_volume DESC LIMIT 10`,
          regionalParams
        ),
        db.queryAll(
          `SELECT COALESCE(SUM(${this._sanctionAmountExpr('a')}), 0) AS sanctioned_volume
           FROM ${TABLES.LOAN_APPLICATIONS} a
           WHERE (
             (
               a.application_status IN ('disbursed', 'closed', 'closed_without_full_penalty', 'settlement_closed', 'defaulted')
               AND a.disbursed_at IS NOT NULL
               AND a.disbursed_at BETWEEN ? AND ?
             )
             OR (
               a.application_status IN (
                 'approved', 'offer_sent', 'offer_accepted',
                 'video_declaration_pending', 'video_declaration_submitted', 'video_declaration_rejected',
                 'esign_pending', 'esign_completed', 'mandate_pending', 'payment_pending'
               )
               AND COALESCE(
                 a.approved_at,
                 a.uw_decision_at,
                 a.loan_account_issued_at,
                 a.offer_sent_at
               ) BETWEEN ? AND ?
             )
           )
             ${extraWhere}`,
          [s, e, s, e, ...extraParams]
        ),
        db.queryAll(
          `SELECT COALESCE(SUM(debit), 0) as total_collected
           FROM tbl_ledger_entries
           WHERE entry_type IN (${CASH_IN_ENTRY_TYPES_SQL}) AND account_name = 'Cash_At_Bank'
           AND created_at BETWEEN ? AND ?`,
          [s, e]
        ),
        db.queryAll(
          `SELECT COALESCE(SUM(credit), 0) as total_interest
           FROM tbl_ledger_entries
           WHERE account_name = 'Interest_Income'
           AND created_at BETWEEN ? AND ?`,
          [s, e]
        ),
      ]);

      return {
        applications: {
          total: current.totalApps,
          disbursed: current.disbursedApps,
          rejected: current.rejectedApps,
          conversion: current.conversion.toFixed(2),
          growth: {
            conversion: this._getGrowthRate(current.conversion, previous.conversion),
            disbursed: this._getGrowthRate(current.disbursedApps, previous.disbursedApps)
          }
        },
        financials: {
          netDisbursedVolume: current.disbursedVolume,
          totalSanctionedVolume: parseFloat(sanctionedData[0]?.sanctioned_volume || 0),
          totalDeductions: current.deductions,
          processingFees: current.totalFees,
          interestCollected: parseFloat(interestCollectedData[0]?.total_interest || 0),
          gstAmount: current.gst,
          repaymentVolume: parseFloat(collectionsData[0]?.total_collected || 0),
          growth: {
            volume: this._getGrowthRate(current.disbursedVolume, previous.disbursedVolume),
            deductions: this._getGrowthRate(current.deductions, previous.deductions)
          }
        },
        efficiency: {
          avgTatHours: current.avgTat.toFixed(1),
          growthTat: this._getGrowthRate(previous.avgTat, current.avgTat),
        },
        retention: {
          new: Number(retentionData[0]?.new_borrowers || 0),
          repeat: Number(retentionData[0]?.repeat_borrowers || 0)
        },
        regional: regionalStats,
      };
    } catch (error) {
      console.error('[AnalyticsService] Error:', error);
      throw error;
    }
  }

  /**
   * Helper to get NPA Classification based on DPD
   */
  _getNPAClassification(dpd) {
    if (dpd <= 0) return 'Standard';
    if (dpd <= 30) return 'SMA-0';
    if (dpd <= 60) return 'SMA-1';
    if (dpd <= 90) return 'SMA-2';
    return 'NPA';
  }

  /** Unified repayment metrics per loan — paid, pending, penalty, DPD in one pass.
   * Scoped to lifetime disbursed portfolio (includes settlement_closed).
   */
  _unifiedRepaymentMetricsSql(dateClause = '') {
    const scopeJoin = `INNER JOIN ${TABLES.LOAN_APPLICATIONS} la_scope ON r.loan_application_id = la_scope.id
         AND la_scope.application_status IN ${PORTFOLIO_DISBURSED_STATUSES_SQL} ${dateClause.replace(/\bla\./g, 'la_scope.')}`;
    return `
      SELECT
        r.loan_application_id,
        SUM(CASE WHEN r.status = 'paid' THEN r.amount + COALESCE(r.penalty_component, 0) ELSE 0 END) AS total_paid,
        SUM(CASE WHEN r.status = 'pending' THEN r.amount ELSE 0 END) AS total_pending,
        SUM(
          CASE
            WHEN r.status = 'pending' AND r.due_date < CURDATE()
              THEN r.amount * ${PENAL_INTEREST_RATE} * DATEDIFF(CURDATE(), r.due_date)
            WHEN r.status = 'pending'
              THEN COALESCE(r.penalty_component, 0)
            ELSE 0
          END
        ) AS pending_penalty,
        COUNT(CASE WHEN r.status = 'pending' AND r.due_date < CURDATE() THEN 1 END) AS overdue_count,
        MAX(
          CASE
            WHEN r.status = 'pending' AND r.due_date < CURDATE()
            THEN DATEDIFF(CURDATE(), r.due_date)
            ELSE 0
          END
        ) AS max_dpd,
        SUM(CASE WHEN r.status = 'pending' THEN r.amount ELSE 0 END) AS pending_amount
      FROM ${TABLES.REPAYMENTS} r
      ${scopeJoin}
      GROUP BY r.loan_application_id
    `;
  }

  /** @deprecated Use _unifiedRepaymentMetricsSql — kept for export compatibility */
  _repaymentAggByLoanSql() {
    return `
      SELECT
        loan_application_id,
        MAX(
          CASE
            WHEN status = 'pending' AND due_date < CURDATE()
            THEN DATEDIFF(CURDATE(), due_date)
            ELSE 0
          END
        ) AS max_dpd,
        SUM(CASE WHEN status = 'pending' THEN amount ELSE 0 END) AS pending_amount
      FROM ${TABLES.REPAYMENTS}
      GROUP BY loan_application_id
    `;
  }

  /**
   * Portfolio Health Snapshot
   * Shows: Total Disbursed vs Total Collected vs Outstanding
   * With customer-level breakdown and robust filtering
   */
  async getPortfolioSnapshot(filters = {}) {
    const { startDate, endDate, search, status, dpdBucket, minAmount, maxAmount, page = 1, limit = 20 } = filters;
    const offset = (parseInt(page, 10) - 1) * parseInt(limit, 10);
    const dateParams = [];
    let dateClause = '';
    if (startDate) {
      dateClause += ' AND la.disbursed_at >= ?';
      dateParams.push(startDate + ' 00:00:00');
    }
    if (endDate) {
      dateClause += ' AND la.disbursed_at <= ?';
      dateParams.push(endDate + ' 23:59:59');
    }

    const repaymentMetricsSql = this._unifiedRepaymentMetricsSql(dateClause);
    const metricsScopeParams = dateClause ? [...dateParams] : [];
    const withMetricsScope = (params = []) => [...metricsScopeParams, ...params];

    const [summaryRows, collectedRows, outstandingRows, dpdBucketRows] = await Promise.all([
      db.queryAll(`
        SELECT 
          COUNT(DISTINCT la.id) as total_loans,
          COALESCE(SUM(la.disbursement_amount), 0) as total_disbursed,
          COALESCE(SUM(la.total_repayment_amount), 0) as total_expected,
          COUNT(DISTINCT CASE WHEN la.application_status IN ${SYSTEM_CLOSED_STATUSES_SQL} THEN la.id END) as closed_loans,
          COUNT(DISTINCT CASE WHEN la.application_status = 'disbursed' THEN la.id END) as active_loans
        FROM ${TABLES.LOAN_APPLICATIONS} la
        WHERE la.application_status IN ${PORTFOLIO_DISBURSED_STATUSES_SQL}
        ${dateClause}
      `, [...dateParams]),
      db.queryAll(`
        SELECT 
          COALESCE(SUM(r.amount), 0) as collected_principal,
          COALESCE(SUM(r.penalty_component), 0) as collected_penalty,
          COUNT(*) as paid_emis
        FROM ${TABLES.REPAYMENTS} r
        INNER JOIN ${TABLES.LOAN_APPLICATIONS} la ON r.loan_application_id = la.id
        WHERE r.status = 'paid'
        AND la.application_status IN ${PORTFOLIO_DISBURSED_STATUSES_SQL}
        ${dateClause}
      `, [...dateParams]),
      db.queryAll(`
        SELECT 
          COALESCE(SUM(r.amount), 0) as outstanding_principal,
          COALESCE(SUM(
            CASE
              WHEN r.due_date < CURDATE()
                THEN r.amount * ${PENAL_INTEREST_RATE} * DATEDIFF(CURDATE(), r.due_date)
              ELSE COALESCE(r.penalty_component, 0)
            END
          ), 0) as outstanding_penalty,
          COUNT(*) as pending_emis,
          COUNT(CASE WHEN r.due_date < CURDATE() THEN 1 END) as overdue_emis,
          COALESCE(SUM(CASE WHEN r.due_date < CURDATE() THEN r.amount ELSE 0 END), 0) as overdue_amount
        FROM ${TABLES.REPAYMENTS} r
        INNER JOIN ${TABLES.LOAN_APPLICATIONS} la ON r.loan_application_id = la.id
        WHERE r.status = 'pending'
        AND la.application_status IN ${OUTSTANDING_LOAN_STATUSES_SQL}
        ${dateClause}
      `, [...dateParams]),
      db.queryAll(`
        SELECT
          CASE
            WHEN COALESCE(d.max_dpd, 0) <= 0 THEN 'on_track'
            WHEN d.max_dpd <= 7 THEN '1-7'
            WHEN d.max_dpd <= 15 THEN '8-15'
            WHEN d.max_dpd <= 30 THEN '16-30'
            WHEN d.max_dpd <= 60 THEN '31-60'
            WHEN d.max_dpd <= 90 THEN '61-90'
            ELSE '90+'
          END AS bucket_key,
          COUNT(*) AS cnt,
          COALESCE(SUM(d.pending_amount), 0) AS amt
        FROM ${TABLES.LOAN_APPLICATIONS} la
        LEFT JOIN (${repaymentMetricsSql}) d ON d.loan_application_id = la.id
        WHERE la.application_status = 'disbursed'
        ${dateClause}
        GROUP BY bucket_key
      `, withMetricsScope(dateParams)),
    ]);

    const bucketMap = {};
    for (const row of dpdBucketRows || []) {
      bucketMap[row.bucket_key] = {
        count: Number(row.cnt || 0),
        amount: parseFloat(row.amt || 0),
      };
    }

    let customerWhere = `la.application_status IN ${PORTFOLIO_DISBURSED_STATUSES_SQL}`;
    const customerParams = [];

    if (startDate) { customerWhere += ` AND la.disbursed_at >= ?`; customerParams.push(startDate + ' 00:00:00'); }
    if (endDate) { customerWhere += ` AND la.disbursed_at <= ?`; customerParams.push(endDate + ' 23:59:59'); }
    if (search) {
      customerWhere += ` AND (up.full_name LIKE ? OR u.mobile LIKE ? OR up.pancard LIKE ? OR la.loan_account_number LIKE ? OR la.lead_id LIKE ?)`;
      const q = `%${search}%`;
      customerParams.push(q, q, q, q, q);
    }
    if (minAmount) { customerWhere += ` AND la.disbursement_amount >= ?`; customerParams.push(parseFloat(minAmount)); }
    if (maxAmount) { customerWhere += ` AND la.disbursement_amount <= ?`; customerParams.push(parseFloat(maxAmount)); }

    let havingClause = '';
    if (status === 'overdue') {
      havingClause = 'HAVING max_dpd > 0 AND la.application_status = "disbursed"';
    } else if (status === 'on_track') {
      havingClause = 'HAVING max_dpd <= 0 AND la.application_status = "disbursed"';
    } else if (status === 'closed') {
      customerWhere = customerWhere.replace(
        PORTFOLIO_DISBURSED_STATUSES_SQL,
        SYSTEM_CLOSED_STATUSES_SQL
      );
    }

    if (dpdBucket) {
      const bucketRanges = { '1-7': [1,7], '8-15': [8,15], '16-30': [16,30], '31-60': [31,60], '61-90': [61,90], '90+': [90,9999] };
      const range = bucketRanges[dpdBucket];
      if (range) {
        havingClause = `HAVING max_dpd BETWEEN ${range[0]} AND ${range[1]}`;
      }
    }

    const customerQuery = `
      SELECT 
        la.id as application_id,
        la.lead_id,
        la.loan_account_number,
        la.application_status,
        la.disbursement_amount,
        la.total_repayment_amount as total_payable,
        la.disbursed_at,
        up.full_name as customer_name,
        u.mobile as customer_mobile,
        up.pancard as customer_pan,
        up.city as customer_city,
        COALESCE(rep.total_paid, 0) as total_collected,
        COALESCE(rep.total_pending, 0) as total_outstanding,
        COALESCE(rep.pending_penalty, 0) as penalty_outstanding,
        COALESCE(rep.overdue_count, 0) as overdue_emis,
        COALESCE(rep.max_dpd, 0) as max_dpd
      FROM ${TABLES.LOAN_APPLICATIONS} la
      INNER JOIN ${TABLES.USERS} u ON la.user_id = u.id
      LEFT JOIN ${TABLES.USER_PROFILES} up ON la.user_id = up.user_id
      LEFT JOIN (${repaymentMetricsSql}) rep ON la.id = rep.loan_application_id
      WHERE ${customerWhere}
      ${havingClause}
      ORDER BY max_dpd DESC, la.disbursed_at DESC
      LIMIT ${parseInt(limit)} OFFSET ${offset}
    `;

    const customers = await db.queryAll(customerQuery, withMetricsScope(customerParams));

    let totalCustomers = 0;
    if (!havingClause && !dpdBucket) {
      const countRow = await db.query(
        `SELECT COUNT(*) AS total
         FROM ${TABLES.LOAN_APPLICATIONS} la
         INNER JOIN ${TABLES.USERS} u ON la.user_id = u.id
         LEFT JOIN ${TABLES.USER_PROFILES} up ON la.user_id = up.user_id
         WHERE ${customerWhere}`,
        customerParams
      );
      totalCustomers = Number(countRow?.total || 0);
    } else {
      const countQuery = `
        SELECT COUNT(*) as total FROM (
          SELECT la.id, COALESCE(rep.max_dpd, 0) as max_dpd, la.application_status
          FROM ${TABLES.LOAN_APPLICATIONS} la
          INNER JOIN ${TABLES.USERS} u ON la.user_id = u.id
          LEFT JOIN ${TABLES.USER_PROFILES} up ON la.user_id = up.user_id
          LEFT JOIN (${repaymentMetricsSql}) rep ON la.id = rep.loan_application_id
          WHERE ${customerWhere}
          ${havingClause}
        ) sub
      `;
      const countResult = await db.queryAll(countQuery, withMetricsScope(customerParams));
      totalCustomers = countResult[0]?.total || 0;
    }

    const summary = summaryRows[0] || {};
    const collected = collectedRows[0] || {};
    const outstanding = outstandingRows[0] || {};

    const totalCollected = parseFloat(collected.collected_principal || 0) + parseFloat(collected.collected_penalty || 0);
    const totalOutstanding = parseFloat(outstanding.outstanding_principal || 0) + parseFloat(outstanding.outstanding_penalty || 0);
    const totalExpected = parseFloat(summary.total_expected || 0);
    const collectionEfficiency = totalExpected > 0 ? ((totalCollected / totalExpected) * 100).toFixed(1) : 0;

    return {
      summary: {
        totalLoans: summary.total_loans || 0,
        activeLoans: summary.active_loans || 0,
        closedLoans: summary.closed_loans || 0,
        totalDisbursed: parseFloat(summary.total_disbursed || 0),
        totalExpected: totalExpected,
        totalCollected: totalCollected,
        totalOutstanding: totalOutstanding,
        overdueAmount: parseFloat(outstanding.overdue_amount || 0),
        collectionEfficiency: parseFloat(collectionEfficiency),
        paidEmis: collected.paid_emis || 0,
        pendingEmis: outstanding.pending_emis || 0,
        overdueEmis: outstanding.overdue_emis || 0
      },
      dpdDistribution: bucketMap,
      customers: customers.map(c => ({
        applicationId: c.application_id,
        leadId: c.lead_id || null,
        loanAccountNumber: c.loan_account_number || null,
        status: c.application_status,
        customerName: c.customer_name || 'Unknown',
        customerMobile: c.customer_mobile,
        customerPan: c.customer_pan ? c.customer_pan.substring(0, 4) + '****' + c.customer_pan.substring(8) : null,
        customerCity: c.customer_city,
        disbursedAmount: parseFloat(c.disbursement_amount || 0),
        totalPayable: parseFloat(c.total_payable || 0),
        totalCollected: parseFloat(c.total_collected || 0),
        totalOutstanding: parseFloat(c.total_outstanding || 0),
        penaltyOutstanding: parseFloat(c.penalty_outstanding || 0),
        maxDPD: c.max_dpd || 0,
        npaClassification: this._getNPAClassification(c.max_dpd || 0),
        overdueEmis: c.overdue_emis || 0,
        disbursedAt: c.disbursed_at
      })),
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total: totalCustomers,
        totalPages: Math.ceil(totalCustomers / parseInt(limit))
      }
    };
  }

  /**
   * Get raw portfolio data for CSV export
   * No pagination, limited to 5000 records for safety
   */
  async getPortfolioExportData(filters = {}) {
    filters.limit = 5000;
    filters.page = 1;
    const result = await this.getPortfolioSnapshot(filters);

    return result.customers.map(c => ({
      'Loan Account / Lead': c.loanAccountNumber || c.leadId || '-',
      'Customer Name': c.customerName,
      'Mobile': c.customerMobile,
      'City': c.customerCity,
      'Disbursed Date': c.disbursedAt ? moment(c.disbursedAt).format('YYYY-MM-DD') : '-',
      'Disbursed Amount': c.disbursedAmount,
      'Total Collected': c.totalCollected,
      'Total Outstanding': c.totalOutstanding,
      'Penalty Due': c.penaltyOutstanding,
      'Max DPD': c.maxDPD,
      'NPA Status': c.npaClassification,
      'Status': c.status.toUpperCase()
    }));
  }
}

module.exports = new AnalyticsService();
