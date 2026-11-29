require('dotenv').config();
const analyticsService = require('../modules/loan/services/analytics/analyticsService');
const { db, TABLES } = require('../modules/admin/services/shared/shared');
const { clearCache } = require('../middleware/cacheMiddleware');

(async () => {
  const metricsSql = analyticsService._unifiedRepaymentMetricsSql(' AND la.disbursed_at >= ? AND la.disbursed_at <= ?');
  const dpdExplain = await db.queryAll(`
    EXPLAIN SELECT COUNT(*) FROM (
      SELECT la.id FROM ${TABLES.LOAN_APPLICATIONS} la
      LEFT JOIN (${metricsSql}) d ON d.loan_application_id = la.id
      WHERE la.application_status = 'disbursed'
      AND la.disbursed_at >= ? AND la.disbursed_at <= ?
    ) x
  `, ['2026-01-01 00:00:00', '2026-12-31 23:59:59', '2026-01-01 00:00:00', '2026-12-31 23:59:59']);
  console.log('DPD EXPLAIN keys:', dpdExplain.map((r) => r.key || 'NULL').join(', '));

  const t0 = Date.now();
  const metrics = await analyticsService.getOperationsMetrics('2026-01-01', '2026-08-12', {});
  console.log('getOperationsMetrics ms:', Date.now() - t0, 'apps:', metrics.applications?.total);

  const t1 = Date.now();
  const portfolio = await analyticsService.getPortfolioSnapshot({ startDate: '2026-01-01', endDate: '2026-08-12', page: 1, limit: 20 });
  console.log('getPortfolioSnapshot ms:', Date.now() - t1, 'loans:', portfolio.summary?.totalLoans);

  await clearCache('analytics_shared');
  console.log('analytics cache clear ok');
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
